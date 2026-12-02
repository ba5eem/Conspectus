/**
 * Benchmark driver (S27). Runs inside the `test` container (it needs the Docker socket to read container
 * statistics and logs, exactly like the lifecycle tests). scripts/bench.sh calls it around each k6 run:
 *
 *   prepare  <workload> <dir>   create the bench event(s), schema and 100 devices; write <dir>/setup.json
 *   sample   <dir>              sample CPU, memory and queue depth every 2 s into <dir>/samples.jsonl until <dir>/stop exists
 *   jobs     <dir>              start a report, an archive and an analytics run together; time each (exports workload)
 *   finish   <workload> <dir>   wait for the backlog to drain; record storage growth and counts in <dir>/post.json
 *   provision <dir>             provisioning and teardown trials: idle, two at once, under ingestion load, under CPU stress
 *   teardown                    destroy every bench event (and switch the demo off)
 *   report   <benchDir>         aggregate every workload directory into results.json and results.md
 *
 * All numbers are measured on whatever machine runs Docker; on the dev Mac they are local, not production, numbers.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import postgres from 'postgres';
import { API, client, destroyAll, docker, grantEventQuota, ingest, login, resourceNamesFor, uniq, useInternalTier, waitFor, waitForState, type Client } from '../helpers.ts';

const BENCH_EMAIL = 'bench@example.test';
const ADMIN_EMAIL = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
const DEVICES = Number(process.env.BENCH_DEVICES ?? 100);
const HISTORY_MESSAGES = Number(process.env.HISTORY_MESSAGES ?? 100_000);
const PUBLIC = process.env.PUBLIC_BASE_URL ?? 'http://conspectus.localhost:8080';
const [cmd, a1, a2] = process.argv.slice(2);

const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const write = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v, null, 1));
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const log = (...a: unknown[]) => console.log(`[bench ${new Date().toISOString().slice(11, 19)}]`, ...a);

async function benchClient(): Promise<{ c: Client; cookie: string }> {
  const cookie = await login(BENCH_EMAIL);
  return { c: client(cookie), cookie };
}

async function eventDbExec(eventId: string, sqlText: string): Promise<string> {
  const { db } = await resourceNamesFor(eventId);
  const ex = await docker.getContainer(db).exec({ Cmd: ['psql', '-U', 'event', '-d', 'event', '-Atc', sqlText], AttachStdout: true, AttachStderr: true });
  const stream = await ex.start({});
  const chunks: Buffer[] = [];
  await new Promise<void>((res) => { stream.on('data', (b: Buffer) => chunks.push(b)); stream.on('end', () => res()); });
  // Docker multiplexes stdout/stderr with 8-byte frame headers.
  const buf = Buffer.concat(chunks);
  let out = '';
  for (let i = 0; i + 8 <= buf.length;) { const len = buf.readUInt32BE(i + 4); out += buf.subarray(i + 8, i + 8 + len).toString(); i += 8 + len; }
  return out.trim();
}
const dbBytes = async (eventId: string) => Number(await eventDbExec(eventId, 'SELECT pg_database_size(current_database())'));

async function createBenchEvent(c: Client, name: string, intervalS: number, hours = 3): Promise<any> {
  const r = await c.post('/api/events', {
    name, slug: uniq('bench'), startsAt: new Date(Date.now() + 4000), endsAt: new Date(Date.now() + hours * 3600_000),
    preflightSeconds: 0, expectedDevices: DEVICES, expectedIntervalSeconds: Math.max(10, intervalS),
  });
  if (r.status !== 201) throw new Error(`create event: ${r.status} ${JSON.stringify(r.body)}`);
  const ev = await waitForState(c, r.body.event.id, ['active'], 300_000);
  // Faster than the free tier's 10 s: capacity measurements run on the operator-only internal tier (ADR 0034).
  if (intervalS < 10) await useInternalTier(ev.id);
  const s = await c.put(`/api/events/${ev.id}/schema`, {
    fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }, { name: 'bat', type: 'number' }],
    mapping: { latitude: 'lat', longitude: 'lon', battery: 'bat' },
  });
  if (s.status !== 200) throw new Error(`schema: ${s.status} ${JSON.stringify(s.body)}`);
  const csv = ['device_id,name,expected_interval_seconds', ...Array.from({ length: DEVICES }, (_, i) => `d${String(i).padStart(3, '0')},Device ${i},${intervalS}`)].join('\n');
  const d = await c.post(`/api/events/${ev.id}/devices/csv`, csv);
  if (d.status !== 201 || d.body.created.length !== DEVICES) throw new Error(`devices: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
  // A geofence and a threshold rule, so the worker does representative work per message.
  const g = await c.post(`/api/events/${ev.id}/geofences`, { name: 'Study area', coordinates: [[123.899, 10.299], [123.903, 10.299], [123.903, 10.303], [123.899, 10.303]] });
  const rl = await c.post(`/api/events/${ev.id}/rules`, { name: 'Hot', kind: 'threshold', field: 'temp', op: '>', threshold: 26.5 });
  if (g.status !== 201 || rl.status !== 201) throw new Error(`geofence ${g.status} ${JSON.stringify(g.body)} / rule ${rl.status} ${JSON.stringify(rl.body)}`);
  const [{ provision_ms }] = await withControl((sql) => sql`SELECT provision_ms FROM events WHERE id = ${ev.id}`);
  return { id: ev.id, slug: ev.slug, provisionMs: provision_ms, devices: d.body.created.map((x: any) => ({ deviceId: x.deviceId, token: x.token })) };
}

async function withControl<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try { return await fn(sql); } finally { await sql.end(); }
}

async function setDemo(enabled: boolean) {
  const admin = client(await login(ADMIN_EMAIL));
  const r = await admin.put('/api/admin/settings', { demo: { enabled, scenarios: ['drones'] } });
  if (r.status !== 200) throw new Error(`demo toggle: ${r.status}`);
}

/** Loads a large history at the highest rate the per-event and per-device limits allow (also a throughput test). */
async function preloadHistory(c: Client, ev: any, dir: string) {
  const per10sDevice = 29; // per-device limit is 300/10 s; the event cap (3000/10 s) is the real bound
  const t0 = Date.now();
  let sent = 0, refused = 0, seq = 0;
  const samples: any[] = [];
  while (sent < HISTORY_MESSAGES) {
    const win = Date.now();
    const lastTs = win;
    await Promise.all(Array.from({ length: 10 }, async (_, w) => {
      for (let k = w; k < ev.devices.length; k += 10) {
        const dev = ev.devices[k];
        const msgs = Array.from({ length: per10sDevice }, (_, j) => {
          const ts = lastTs - (per10sDevice - j) * 300;
          return { message_id: `h${seq}-${dev.deviceId}-${j}`, timestamp: new Date(ts).toISOString(), lat: 10.3 + 0.002 * Math.sin(ts / 6e4 + k), lon: 123.9 + 0.002 * Math.cos(ts / 6e4 + k) + k * 4e-4, temp: 24 + 3 * Math.sin(ts / 3e5 + k), bat: 90 - (ts % 36e5) / 1e5 };
        });
        const r = await ingest(ev.slug, dev.token, { messages: msgs });
        if (r.status === 200) sent += msgs.length; else refused++;
      }
    }));
    seq++;
    const st = (await c.get(`/api/events/${ev.id}/state`)).body.counts;
    samples.push({ t: Date.now() - t0, sent, refused, pending: st?.pending ?? null });
    log(`preload ${sent}/${HISTORY_MESSAGES} refused=${refused} pending=${st?.pending}`);
    const wait = 10_000 - (Date.now() - win);
    if (wait > 0 && sent < HISTORY_MESSAGES) await sleep(wait + 100);
  }
  const ingestS = (Date.now() - t0) / 1000;
  const drainStart = Date.now();
  await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 1_800_000, 2000, 'preload drain');
  const res = { messages: sent, refusedRequests: refused, ingestSeconds: round(ingestS), ingestRatePerS: round(sent / ingestS), drainAfterSeconds: round((Date.now() - drainStart) / 1000), processRatePerS: round(sent / ((Date.now() - t0) / 1000)), dbBytes: await dbBytes(ev.id), samples };
  write(`${dir}/preload.json`, res);
  log('preload done', { ...res, samples: undefined });
}

// ---------------------------------------------------------------- commands
async function prepare(workload: string, dir: string) {
  mkdirSync(dir, { recursive: true });
  await grantEventQuota(BENCH_EMAIL, 2).catch(async () => { await login(BENCH_EMAIL); await grantEventQuota(BENCH_EMAIL, 2); });
  const { c, cookie } = await benchClient();
  const base = { base: 'http://traefik:8080', host: new URL(PUBLIC).host, origin: new URL(PUBLIC).origin, cookie, api: API };
  if (workload === 'exports') {
    // Reuses the large-history event from the history workload (built once; it takes minutes).
    const prev = json(`${dir}/../history/setup.json`);
    const st = await c.get(`/api/events/${prev.events[0].id}`);
    if (st.body.event?.state !== 'active') throw new Error('exports needs the live event from the history workload; run history first');
    write(`${dir}/setup.json`, { ...prev, ...base, workload, dbBytesBefore: await dbBytes(prev.events[0].id) });
    return;
  }
  await destroyAll(c);
  const live = await withControl((sql) => sql`SELECT count(*)::int AS n FROM events WHERE state IN ('provisioning','preflight','active','post_event') AND NOT is_demo`);
  if (live[0].n > 0) throw new Error(`${live[0].n} other live event(s) hold capacity; destroy them first (scripts/cleanup.sh or the UI)`);
  if (workload === 'demo') { await setDemo(true); }
  const interval = ['free10s', 'freehistory'].includes(workload) ? 10 : ['steady5s', 'history', 'burst'].includes(workload) ? 5 : 1;
  const n = workload === 'twoevents' ? 2 : 1;
  const events = [];
  for (let i = 0; i < n; i++) events.push(await createBenchEvent(c, `Benchmark ${workload} ${i + 1}`, interval));
  if (workload === 'demo') {
    await waitFor(async () => (await withControl((sql) => sql`SELECT state FROM events WHERE is_demo AND state = 'active'`)).length > 0, 300_000, 2000, 'demo live');
  }
  if (workload === 'history') await preloadHistory(c, events[0], dir);
  write(`${dir}/setup.json`, { ...base, workload, events, dbBytesBefore: await Promise.all(events.map((e) => dbBytes(e.id))).then((b) => b.reduce((x, y) => x + y, 0)) });
  log(`prepared ${workload}: ${events.map((e) => e.slug).join(', ')}`);
}

async function sampleOnce(setup: any, c: Client | null) {
  const list = await docker.listContainers({ filters: { label: ['io.conspectus.managed=true'], status: ['running'] } });
  const t = Date.now();
  const containers = await Promise.all(list.map(async (ci) => {
    const s: any = await docker.getContainer(ci.Id).stats({ stream: false }).catch(() => null);
    if (!s) return null;
    const cpuDelta = (s.cpu_stats?.cpu_usage?.total_usage ?? 0) - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (s.cpu_stats?.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
    const ncpu = s.cpu_stats?.online_cpus ?? 1;
    const mem = (s.memory_stats?.usage ?? 0) - (s.memory_stats?.stats?.inactive_file ?? 0);
    const name = ci.Names[0].slice(1);
    const comp = ci.Labels['io.conspectus.component'];
    return {
      // Stress containers come from the app image and inherit its Compose labels: name them first.
      name: ci.Labels['io.conspectus.bench'] ? 'conspectus-bench-stress' : comp ? `event-${comp}` : ci.Labels['com.docker.compose.service'] ?? name,
      event: ci.Labels['io.conspectus.event'] ?? null,
      cores: sysDelta > 0 ? round((cpuDelta / sysDelta) * ncpu, 3) : 0,
      memMiB: round(mem / 1048576),
    };
  }));
  let queue: any = null;
  if (c && setup) {
    queue = {};
    for (const e of setup.events) {
      const r = await c.get(`/api/events/${e.id}/state`).catch(() => null);
      queue[e.slug] = r?.body?.counts ?? null;
    }
  }
  return { t, containers: containers.filter(Boolean), queue };
}

async function sample(dir: string) {
  const out = `${dir}/samples.jsonl`;
  let setup: any = null;
  let c: Client | null = null;
  while (!existsSync(`${dir}/stop`)) {
    if (!setup && existsSync(`${dir}/setup.json`)) { setup = json(`${dir}/setup.json`); c = client(setup.cookie); }
    const t = Date.now();
    try { appendFileSync(out, JSON.stringify(await sampleOnce(setup, c)) + '\n'); } catch (e) { log('sample failed', (e as Error).message); }
    await sleep(Math.max(200, 2000 - (Date.now() - t)));
  }
}

async function jobs(dir: string) {
  const setup = json(`${dir}/setup.json`);
  const c = client(setup.cookie);
  const id = setup.events[0].id;
  const t0 = Date.now();
  const [rep, arc, ana] = await Promise.all([
    c.post(`/api/events/${id}/reports`, {}), c.post(`/api/events/${id}/archives`, {}), c.post(`/api/events/${id}/analytics/runs`, {}),
  ]);
  const ids = { report: rep.body.report?.id, archive: arc.body.archive?.id, analytics: ana.body.run?.id };
  const done: Record<string, any> = {};
  const { worker } = await resourceNamesFor(id);
  let workerPeak = 0;
  await waitFor(async () => {
    const s: any = await docker.getContainer(worker).stats({ stream: false });
    workerPeak = Math.max(workerPeak, (s.memory_stats.usage - (s.memory_stats.stats?.inactive_file ?? 0)) / 1048576);
    if (!done.report) { const r = (await c.get(`/api/events/${id}/reports`)).body.reports.find((x: any) => x.id === ids.report); if (r && ['done', 'failed'].includes(r.status)) done.report = { status: r.status, seconds: (Date.now() - t0) / 1000, pages: r.pages, bytes: r.bytes, error: r.error }; }
    if (!done.archive) { const r = (await c.get(`/api/events/${id}/archives`)).body.archives.find((x: any) => x.id === ids.archive); if (r && ['done', 'failed'].includes(r.status)) done.archive = { status: r.status, seconds: (Date.now() - t0) / 1000, bytes: r.bytes, error: r.error }; }
    if (!done.analytics) { const r = (await c.get(`/api/events/${id}/analytics/runs/${ids.analytics}`)).body.run; if (r && ['done', 'failed'].includes(r.status)) done.analytics = { status: r.status, seconds: (Date.now() - t0) / 1000, error: r.error }; }
    return done.report && done.archive && done.analytics;
  }, 1_200_000, 1000, 'report, archive and analytics');
  write(`${dir}/jobs.json`, { ...done, workerPeakMiB: round(workerPeak), startedTogether: true });
  log('jobs', done);
}

async function finish(workload: string, dir: string) {
  const setup = json(`${dir}/setup.json`);
  const c = client(setup.cookie);
  const t0 = Date.now();
  await waitFor(async () => {
    for (const e of setup.events) if ((await c.get(`/api/events/${e.id}/state`)).body.counts.pending > 0) return false;
    return true;
  }, 1_800_000, 1000, 'backlog drain');
  const drainSeconds = (Date.now() - t0) / 1000;
  const counts = await Promise.all(setup.events.map(async (e: any) => (await c.get(`/api/events/${e.id}/state`)).body.counts));
  const bytesAfter = (await Promise.all(setup.events.map((e: any) => dbBytes(e.id)))).reduce((x: number, y: number) => x + y, 0);
  const tables = await eventDbExec(setup.events[0].id, `SELECT string_agg(relname || '=' || pg_total_relation_size(relid), ',') FROM pg_statio_user_tables WHERE pg_total_relation_size(relid) > 1048576`);
  write(`${dir}/post.json`, { workload, drainSeconds: round(drainSeconds), counts, dbBytesBefore: setup.dbBytesBefore, dbBytesAfter: bytesAfter, largeTables: tables });
  log(`finished ${workload}: drain ${round(drainSeconds)} s`, counts);
}

async function teardown() {
  const { c } = await benchClient();
  await destroyAll(c);
  const demo = await withControl((sql) => sql`SELECT count(*)::int AS n FROM events WHERE is_demo AND state <> 'destroyed'`);
  if (demo[0].n) await setDemo(false);
  await grantEventQuota(BENCH_EMAIL, null).catch(() => {});
  log('teardown done');
}

// ---------------------------------------------------------------- free-tier scale (S27 follow-up)
/**
 * Fills a bench event with a complete free-tier dataset written directly into its database: 100 devices, one
 * reading every 10 s for 72 h (2.59 M rows), shaped exactly like ingested and processed rows (payload, original
 * text, positions). Pushing that through the API would take hours at the event cap; storage and query cost are
 * what this measures. Then probes every read endpoint once per round (no other load).
 */
async function fill(dir: string) {
  mkdirSync(dir, { recursive: true });
  const hours = Number(process.env.FILL_HOURS ?? 72);
  const interval = Number(process.env.FILL_INTERVAL_S ?? 10);
  const { c, cookie } = await benchClient();
  await destroyAll(c);
  const ev = await createBenchEvent(c, 'Free-tier scale', interval, 3);
  const perDevice = Math.floor((hours * 3600) / interval);
  // The dataset is research data measured over the last `hours`: move the event start before it, so the rows
  // are consistent with ingestion's rule (readings measured before the start are preflight test data).
  await withControl((sql) => sql`UPDATE events SET starts_at = now() - make_interval(secs => ${hours * 3600 + 60}) WHERE id = ${ev.id}`);
  const before = await dbBytes(ev.id);
  const t0 = Date.now();
  // Chronological across devices (like real ingestion), in 12 time chunks.
  const chunk = Math.ceil(perDevice / 12);
  for (let a = 0; a < perDevice; a += chunk) {
    const b = Math.min(perDevice, a + chunk) - 1;
    await eventDbExec(ev.id, `
      INSERT INTO telemetry_raw (device_id, message_id, measured_at, received_at, schema_version, is_test, payload, payload_text, processed_at, lat, lon)
      SELECT d.id, 'r' || g, t.ts, t.ts + interval '200 ms', 1, false, p.p, p.p::text, t.ts + interval '1 s', l.lat, l.lon
      FROM generate_series(${a}, ${b}) g
      CROSS JOIN (SELECT id, row_number() OVER (ORDER BY device_key) - 1 AS n FROM devices) d
      CROSS JOIN LATERAL (SELECT now() - make_interval(secs => ${hours * 3600}) + make_interval(secs => g * ${interval}) AS ts) t
      CROSS JOIN LATERAL (SELECT 10.3 + 0.002 * sin(g / 60.0 + d.n) AS lat, 123.9 + 0.002 * cos(g / 60.0 + d.n) + d.n * 0.0004 AS lon) l
      CROSS JOIN LATERAL (SELECT jsonb_build_object('message_id', 'r' || g, 'timestamp', to_char(t.ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                 'lat', round(l.lat::numeric, 6), 'lon', round(l.lon::numeric, 6), 'temp', round((24 + 3 * sin(g / 300.0 + d.n))::numeric, 2),
                 'bat', round(greatest(5, 100 - g * 95.0 / ${perDevice})::numeric, 1)) AS p) p
      ORDER BY g, d.n`);
    log(`fill: steps ${a}-${b} done (${round((Date.now() - t0) / 1000)} s)`);
  }
  await eventDbExec(ev.id, `
    INSERT INTO device_state (device_id, measured_at, received_at, geom, values, message_count)
    SELECT DISTINCT ON (r.device_id) r.device_id, r.measured_at, r.received_at, ST_SetSRID(ST_MakePoint(r.lon, r.lat), 4326), r.payload, ${perDevice}
    FROM telemetry_raw r ORDER BY r.device_id, r.measured_at DESC
    ON CONFLICT (device_id) DO UPDATE SET measured_at = EXCLUDED.measured_at, received_at = EXCLUDED.received_at, geom = EXCLUDED.geom, values = EXCLUDED.values, message_count = EXCLUDED.message_count`);
  await eventDbExec(ev.id, 'VACUUM ANALYZE telemetry_raw');
  const after = await dbBytes(ev.id);
  const rows = Number(await eventDbExec(ev.id, 'SELECT count(*) FROM telemetry_raw'));
  const table = Number(await eventDbExec(ev.id, "SELECT pg_total_relation_size('telemetry_raw')"));
  const payloadAvg = Number(await eventDbExec(ev.id, 'SELECT avg(length(payload_text)) FROM (SELECT payload_text FROM telemetry_raw LIMIT 10000) s'));
  const res = { hours, interval, devices: DEVICES, rows, fillSeconds: round((Date.now() - t0) / 1000), dbBytesBefore: before, dbBytesAfter: after, telemetryRawBytes: table, bytesPerRow: round(table / rows), payloadTextAvgBytes: round(payloadAvg) };
  write(`${dir}/fill.json`, res);
  write(`${dir}/setup.json`, { base: 'http://traefik:8080', host: new URL(PUBLIC).host, origin: new URL(PUBLIC).origin, cookie, api: API, workload: 'fill', events: [ev], dbBytesBefore: after });
  log('fill', res);
  await probe(dir);
}

/** Single-request latency of every read endpoint the dashboard and Playback use (3 rounds, no other load). */
async function probe(dir: string) {
  const setup = json(`${dir}/setup.json`);
  const ev = setup.events[0];
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const eps: [string, string][] = [
    ['state', `/api/events/${ev.id}/state`],
    ['history_summary', `/api/events/${ev.id}/history/summary`],
    ['history_tracks_full', `/api/events/${ev.id}/history/tracks?from=${iso(now - 73 * 3600_000)}&to=${iso(now)}&maxPoints=3000`],
    ['history_tracks_1h', `/api/events/${ev.id}/history/tracks?from=${iso(now - 3600_000)}&to=${iso(now)}&maxPoints=3000`],
    ['history_at', `/api/events/${ev.id}/history/at?t=${iso(now - 36 * 3600_000)}`],
    ['history_alerts', `/api/events/${ev.id}/history/alerts`],
    ['telemetry_page', `/api/events/${ev.id}/telemetry?limit=200`],
    ['device_series_60m', `/api/events/${ev.id}/devices/d000/series`],
    ['inspector', `/api/events/${ev.id}/inspector`],
    ['capacity', `/api/events/${ev.id}/capacity`],
  ];
  const out: Record<string, { status: number; ms: number[] }> = {};
  for (let round = 0; round < 3; round++) {
    for (const [name, path] of eps) {
      const t = performance.now();
      const status = await fetch(`${API}${path}`, { headers: { cookie: setup.cookie }, signal: AbortSignal.timeout(120_000) })
        .then(async (r) => { await r.arrayBuffer(); return r.status; }, () => 0); // 0 = timed out after 120 s
      (out[name] ??= { status, ms: [] }).ms.push(Math.round(performance.now() - t));
      if (status !== 200) out[name].status = status;
    }
  }
  write(`${dir}/probe.json`, out);
  for (const [k, v] of Object.entries(out)) log(`probe ${k}: ${v.status} ${v.ms.join(' / ')} ms`);
}

// ---------------------------------------------------------------- provisioning trials
async function logTimes(container: string) {
  const c = docker.getContainer(container);
  const info = await c.inspect();
  const raw = (await c.logs({ stdout: true, stderr: true, timestamps: true })) as unknown as Buffer;
  const text = raw.toString('latin1');
  const at = (re: RegExp, last = false) => {
    const lines = text.split('\n').filter((l) => re.test(l));
    const l = last ? lines.at(-1) : lines[0];
    const m = l?.match(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)/);
    return m ? Date.parse(m[1]) : null;
  };
  return { started: Date.parse(info.State.StartedAt), created: Date.parse(info.Created), at };
}

async function oneTrial(c: Client, label: string): Promise<any> {
  const t0 = Date.now();
  const r = await c.post('/api/events', { name: `Provisioning ${label}`, slug: uniq('prov'), startsAt: new Date(Date.now() + 1000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 0, expectedDevices: 5 });
  if (r.status !== 201) throw new Error(`create: ${r.status} ${JSON.stringify(r.body)}`);
  const id = r.body.event.id;
  const ev = await waitForState(c, id, ['active'], 300_000);
  const wallLive = Date.now() - t0;
  const [row] = await withControl((sql) => sql`SELECT e.provision_ms, e.provision_at, e.provisioned_at, a.detail FROM events e LEFT JOIN audit_log a ON a.event_id = e.id AND a.action = 'event.provisioned' WHERE e.id = ${id}`);
  const names = await resourceNamesFor(id);
  const db = await logTimes(names.db);
  const wk = await logTimes(names.worker);
  const initDone = db.at(/PostgreSQL init process complete/);
  const ready = db.at(/database system is ready to accept connections/, true);
  const schema = wk.at(/event schema ready/);
  const logs = {
    db_create_to_start: db.started - db.created,
    db_initdb_and_init_scripts: initDone ? initDone - db.started : null,
    db_final_start: initDone && ready ? ready - initDone : null,
    worker_start_to_schema_ready: schema ? schema - wk.started : null,
  };
  const td0 = Date.now();
  await c.post(`/api/events/${id}/destroy`, { confirmSlug: ev.slug });
  await waitForState(c, id, ['destroyed'], 300_000);
  const wallDestroy = Date.now() - td0;
  const [t] = await withControl((sql) => sql`SELECT teardown_ms FROM events WHERE id = ${id}`);
  const res = { label, provisionMs: row.provision_ms, wallToLiveMs: wallLive, phases: row.detail?.phases ?? null, logs, teardownMs: t.teardown_ms, wallDestroyMs: wallDestroy };
  log(label, JSON.stringify(res));
  return res;
}

async function startCpuStress(cores: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < cores; i++) {
    const ct = await docker.createContainer({
      name: uniq(`conspectus-bench-stress-${i}`), Image: 'conspectus/app:dev', Cmd: ['node', '-e', 'for(;;){}'],
      Labels: { 'io.conspectus.managed': 'true', 'io.conspectus.bench': 'stress' },
      HostConfig: { NanoCpus: 1e9, Memory: 64 * 1048576, AutoRemove: true, NetworkMode: 'none', CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'] },
    });
    await ct.start();
    ids.push(ct.id);
  }
  return ids;
}
/** Host I/O (fsync-heavy writers) and memory pressure: the other kinds of load seen during slow local runs. */
async function startStress(kind: 'io' | 'mem', n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const cmd = kind === 'io'
      ? ['sh', '-c', 'while :; do dd if=/dev/zero of=/tmp/w bs=1M count=256 conv=fsync 2>/dev/null; rm -f /tmp/w; done']
      : ['node', '-e', 'const a=[];for(let i=0;i<20;i++)a.push(Buffer.alloc(100*1048576,1));setInterval(()=>{for(const b of a)b[Math.floor(Math.random()*b.length)]++},50)'];
    const ct = await docker.createContainer({
      name: uniq(`conspectus-bench-stress-${kind}-${i}`), Image: 'conspectus/app:dev', Cmd: cmd, User: '0:0',
      Labels: { 'io.conspectus.managed': 'true', 'io.conspectus.bench': 'stress' },
      HostConfig: { NanoCpus: 1e9, Memory: kind === 'mem' ? 2300 * 1048576 : 128 * 1048576, AutoRemove: true, NetworkMode: 'none', CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'] },
    });
    await ct.start();
    ids.push(ct.id);
  }
  return ids;
}
const stopAll = async (ids: string[]) => { await Promise.all(ids.map((id) => docker.getContainer(id).kill().catch(() => {}))); };

async function ingestionLoad(ev: any, stopFlag: { stop: boolean }) {
  // ~100 messages per second: 100 devices, 1 message each per second.
  let i = 0;
  while (!stopFlag.stop) {
    const t = Date.now();
    await Promise.all(ev.devices.map((d: any) => ingest(ev.slug, d.token, { messages: [{ message_id: `p${i}-${d.deviceId}`, timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9, temp: 24, bat: 80 }] }).catch(() => null)));
    i++;
    await sleep(Math.max(0, 1000 - (Date.now() - t)));
  }
}

async function provision(dir: string) {
  mkdirSync(dir, { recursive: true });
  const trials = Number(process.env.PROVISION_TRIALS ?? 3);
  await login(BENCH_EMAIL);
  await grantEventQuota(BENCH_EMAIL, 2);
  const { c } = await benchClient();
  await destroyAll(c);
  const results: any[] = [];
  const save = () => write(`${dir}/provision.json`, results);
  for (let i = 0; i < trials; i++) { results.push(await oneTrial(c, 'idle')); save(); }
  for (let i = 0; i < Math.max(1, trials - 1); i++) {
    const pair = await Promise.all([oneTrial(c, 'pair'), oneTrial(c, 'pair')]);
    results.push(...pair); save();
  }
  const loadEv = await createBenchEvent(c, 'Provisioning load', 1, 1);
  const flag = { stop: false };
  const load = ingestionLoad(loadEv, flag);
  await sleep(5000);
  for (let i = 0; i < trials; i++) { results.push(await oneTrial(c, 'ingest-100msg/s')); save(); }
  flag.stop = true;
  await load;
  await c.post(`/api/events/${loadEv.id}/destroy`, { confirmSlug: loadEv.slug });
  await waitForState(c, loadEv.id, ['destroyed']);
  const info = await docker.info();
  for (const cores of [Math.max(1, info.NCPU - 2), info.NCPU]) {
    const stress = await startCpuStress(cores);
    try {
      await sleep(2000);
      for (let i = 0; i < trials; i++) { results.push(await oneTrial(c, `cpu-stress-${cores}of${info.NCPU}`)); save(); }
    } finally { await stopAll(stress); }
  }
  for (const [kind, n, label] of [['io', 2, 'io-stress-2-writers'], ['mem', 1, 'mem-pressure-2.2GiB']] as const) {
    const stress = await startStress(kind, n);
    try {
      await sleep(kind === 'mem' ? 15_000 : 3000);
      for (let i = 0; i < trials; i++) { results.push(await oneTrial(c, label)); save(); }
    } finally { await stopAll(stress); }
  }
  await grantEventQuota(BENCH_EMAIL, null).catch(() => {});
  log('provisioning trials done');
}

// ---------------------------------------------------------------- report
const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const med = (xs: number[]) => pct(xs, 50);

function summarizeSamples(file: string) {
  if (!existsSync(file)) return null;
  const rows = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const by: Record<string, { cores: number[]; mem: number[] }> = {};
  const totals: { cores: number; mem: number }[] = [];
  const queue: number[] = [];
  for (const r of rows) {
    const group: Record<string, { cores: number; mem: number }> = {};
    let tc = 0, tm = 0;
    for (const c of r.containers) {
      const k = c.name;
      // The load generator, the bench driver/sampler and stress containers are not part of the platform.
      if (['k6', 'test', 'simulator'].includes(k) || k.startsWith('conspectus-bench')) continue;
      group[k] ??= { cores: 0, mem: 0 };
      group[k].cores += c.cores; group[k].mem += c.memMiB; tc += c.cores; tm += c.memMiB;
    }
    for (const [k, v] of Object.entries(group)) { by[k] ??= { cores: [], mem: [] }; by[k].cores.push(v.cores); by[k].mem.push(v.mem); }
    totals.push({ cores: tc, mem: tm });
    if (r.queue) queue.push(Object.values<any>(r.queue).reduce((a, q) => a + (q?.pending ?? 0), 0));
  }
  const perContainer = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { coresMed: round(med(v.cores)!, 2), coresP95: round(pct(v.cores, 95)!, 2), memMedMiB: round(med(v.mem)!), memMaxMiB: round(Math.max(...v.mem)) }]));
  return {
    samples: rows.length,
    totalCoresMed: round(med(totals.map((t) => t.cores))!, 2), totalCoresP95: round(pct(totals.map((t) => t.cores), 95)!, 2),
    totalMemMedMiB: round(med(totals.map((t) => t.mem))!), totalMemMaxMiB: round(Math.max(...totals.map((t) => t.mem))),
    queueMax: queue.length ? Math.max(...queue) : null, queueMed: queue.length ? med(queue) : null,
    perContainer,
  };
}

function k6Metrics(file: string) {
  if (!existsSync(file)) return null;
  const m = json(file).metrics;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries<any>(m)) {
    const val = v.values;
    if (v.type === 'trend') out[k] = { med: round(val.med), p95: round(val['p(95)']), p99: round(val['p(99)']), max: round(val.max), count: val.count };
    else if (v.type === 'counter') out[k] = { count: val.count, rate: round(val.rate, 2) };
  }
  return out;
}

function report(benchDir: string) {
  const results: Record<string, any> = { generatedAt: new Date().toISOString(), environment: existsSync(`${benchDir}/environment.json`) ? json(`${benchDir}/environment.json`) : null, workloads: {} };
  for (const w of readdirSync(benchDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const d = `${benchDir}/${w}`;
    const r: any = { k6: k6Metrics(`${d}/k6-summary.json`), resources: summarizeSamples(`${d}/samples.jsonl`) };
    for (const f of ['post', 'jobs', 'preload', 'provision', 'meta']) if (existsSync(`${d}/${f}.json`)) r[f] = json(`${d}/${f}.json`);
    if (r.preload) delete r.preload.samples;
    results.workloads[w] = r;
  }
  write(`${benchDir}/results.json`, results);
  // Compact Markdown for TESTING.md
  const L: string[] = [];
  const W = results.workloads;
  L.push('| Workload | Sent | Accepted | 429 | 5xx | Ingest p50 / p95 / p99 ms | Dashboard p50 / p95 ms | Cores med / p95 | Memory med / max MiB | Max queue | Drain s | DB growth MiB |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [w, r] of Object.entries<any>(W)) {
    if (!r.k6) continue;
    const k = r.k6, res = r.resources ?? {}, p = r.post ?? {};
    const ing = k.ingest_ms ?? k.ws_ack_ms;
    L.push(`| ${w} | ${k.msgs_sent?.count ?? '–'} | ${k.msgs_accepted?.count ?? '–'} | ${(k.ingest_429?.count ?? 0) + (k.ws_rate_limited?.count ?? 0)} | ${k.ingest_5xx?.count ?? 0} | ${ing ? `${ing.med} / ${ing.p95} / ${ing.p99}` : '–'} | ${k.dash_latency_ms ? `${k.dash_latency_ms.med} / ${k.dash_latency_ms.p95}` : '–'} | ${res.totalCoresMed ?? '–'} / ${res.totalCoresP95 ?? '–'} | ${res.totalMemMedMiB ?? '–'} / ${res.totalMemMaxMiB ?? '–'} | ${res.queueMax ?? '–'} | ${p.drainSeconds ?? '–'} | ${p.dbBytesAfter ? round((p.dbBytesAfter - p.dbBytesBefore) / 1048576) : '–'} |`);
  }
  if (W.provision?.provision) {
    L.push('', '| Provisioning trial | n | provision_ms med (min–max) | DB initdb+init ms med | DB healthy phase ms med | Worker healthy ms med | Teardown ms med |', '|---|---|---|---|---|---|---|');
    const groups: Record<string, any[]> = {};
    for (const t of W.provision.provision) (groups[t.label] ??= []).push(t);
    for (const [label, ts] of Object.entries(groups)) {
      const f = (fn: (t: any) => number | null) => { const xs = ts.map(fn).filter((x): x is number => typeof x === 'number'); return xs.length ? Math.round(med(xs)!) : '–'; };
      const pm = ts.map((t) => t.provisionMs);
      L.push(`| ${label} | ${ts.length} | ${Math.round(med(pm)!)} (${Math.min(...pm)}–${Math.max(...pm)}) | ${f((t) => t.logs?.db_initdb_and_init_scripts)} | ${f((t) => t.phases?.db_healthy)} | ${f((t) => t.phases?.worker_healthy)} | ${f((t) => t.teardownMs)} |`);
    }
  }
  writeFileSync(`${benchDir}/results.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}

const commands: Record<string, () => Promise<void> | void> = {
  prepare: () => prepare(a1, a2), sample: () => sample(a1), jobs: () => jobs(a1), finish: () => finish(a1, a2),
  provision: () => provision(a1), teardown, report: () => report(a1), fill: () => fill(a1), probe: () => probe(a1),
};
if (!commands[cmd]) { console.error(`usage: driver.ts ${Object.keys(commands).join('|')} ...`); process.exit(2); }
try { await commands[cmd](); process.exit(0); } catch (e) { console.error(e); process.exit(1); }
