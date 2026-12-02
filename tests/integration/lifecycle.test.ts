import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { runSimulation } from '../../services/simulator/src/sim.ts';
import {
  API, client, containerMemMiB, destroyAll, docker, dockerExists, ingest, login, resourceNamesFor, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/**
 * Full event lifecycle against the real stack: provision (real containers) → schema → devices →
 * ingestion semantics → geofence + threshold alerts → simulator → exports → destroy → verify removal.
 */
const CENTER = { lat: 10.3105, lon: 123.9784 };
const d = 0.002; // ~220 m
const SQUARE: [number, number][] = [
  [CENTER.lon - d, CENTER.lat - d], [CENTER.lon + d, CENTER.lat - d], [CENTER.lon + d, CENTER.lat + d], [CENTER.lon - d, CENTER.lat + d],
];

// Real provisioning and teardown wait up to 150 s, so the per-test limit matches (the 30 s default
// is too short on a loaded host; that mismatch caused occasional failures).
describe('full event lifecycle (provision → ingest → teardown)', { timeout: 180_000 }, () => {
  let c: Client;
  let ev: any;
  let names: Awaited<ReturnType<typeof resourceNamesFor>>;
  const tokens: Record<string, string> = {};
  const measurements: Record<string, unknown> = {};

  beforeAll(async () => {
    c = client(await login('lifecycle@example.test'));
    await destroyAll(c);
  });
  afterAll(async () => {
    console.log(`MEASUREMENTS ${JSON.stringify(measurements)}`);
    await destroyAll(c);
  });

  it('provisions an isolated event stack with real Docker resources', async () => {
    const slug = uniq('lc');
    const startsAt = new Date(Date.now() + 4000);
    const res = await c.post('/api/events', {
      name: 'Lifecycle test', slug, timezone: 'Asia/Manila', startsAt, endsAt: new Date(Date.now() + 3600_000),
      preflightSeconds: 600, mapCenter: { ...CENTER, zoom: 15 },
    });
    expect(res.status).toBe(201);
    const t0 = Date.now();
    ev = await waitForState(c, res.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    measurements.provisionWallMs = Date.now() - t0;
    measurements.provisionMs = ev.provisionMs;
    expect(ev.provisionMs).toBeGreaterThan(0);

    names = await resourceNamesFor(ev.id);
    const db = await docker.getContainer(names.db).inspect();
    const worker = await docker.getContainer(names.worker).inspect();
    const net = await docker.getNetwork(names.network).inspect();
    const vol = await docker.getVolume(names.volume).inspect();
    expect(db.State.Running && worker.State.Running).toBe(true);
    expect(db.Config.Labels['io.conspectus.event']).toBe(ev.id);
    expect(vol.Labels['io.conspectus.event']).toBe(ev.id);
    expect(net.Internal).toBe(true);
    expect(db.HostConfig.Memory).toBeGreaterThan(0);
    expect(worker.HostConfig.ReadonlyRootfs).toBe(true);
    expect(Object.keys(db.NetworkSettings.Networks)).toEqual([names.network]);
    // The API container (and only API + event containers) joined the event network.
    const members = Object.values(net.Containers ?? {}).map((m: any) => m.Name).sort();
    expect(members).toContain(names.db);
    expect(members).toContain(names.worker);
    expect(members.some((n: string) => n.includes('api'))).toBe(true);
    expect(members.length).toBe(3);

    ev = await waitForState(c, ev.id, ['active'], 20_000);
  });

  it('defines a custom telemetry schema with semantic lat/lon mapping (versioned)', async () => {
    const bad = await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'latitude', type: 'string' }], mapping: { latitude: 'latitude', longitude: 'nope' } });
    expect(bad.status).toBe(400);
    const def = {
      fields: [
        { name: 'latitude', type: 'number', required: true, unit: 'deg' },
        { name: 'longitude', type: 'number', required: true, unit: 'deg' },
        { name: 'altitude', type: 'number', unit: 'm' },
        { name: 'battery', type: 'number', min: 0, max: 100, unit: '%' },
        { name: 'speed', type: 'number', unit: 'm/s' },
        { name: 'temperature', type: 'number', unit: '°C', warningMax: 40 },
        { name: 'flight_mode', type: 'string', enum: ['AUTO', 'LOITER', 'MANUAL'] },
        { name: 'armed', type: 'boolean' },
      ],
      mapping: { latitude: 'latitude', longitude: 'longitude', altitude: 'altitude', battery: 'battery', speed: 'speed' },
    };
    const v1 = await c.put(`/api/events/${ev.id}/schema`, { fields: def.fields.slice(0, 2), mapping: { latitude: 'latitude', longitude: 'longitude' } });
    const v2 = await c.put(`/api/events/${ev.id}/schema`, def);
    expect(v1.status).toBe(200);
    expect(v2.body.schema.version).toBe(v1.body.schema.version + 1);
    expect((await c.get(`/api/events/${ev.id}/schema`)).body.schema.definition.fields).toHaveLength(8);
  });

  it('registers devices manually and by CSV, with one-time tokens and revocation', async () => {
    const m = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'drone-001', name: 'Drone 1' });
    expect(m.status).toBe(201);
    expect(m.body.device.token).toMatch(/^cxd_/);
    tokens['drone-001'] = m.body.device.token;
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'drone-001' })).status).toBe(409);

    const csv = 'device_id,name,description,latitude,longitude\ndrone-002,Drone 2,,,\ndrone-003,Drone 3,,,\ndrone-004,Drone 4,,,\ndrone-005,Drone 5,,,\nbuoy-1,"Buoy, north",stationary,10.3200,123.9800\ndrone-002,dup,,,\nbad id!,x,,,\n';
    const r = await c.post(`/api/events/${ev.id}/devices/csv`, csv);
    expect(r.status).toBe(201);
    expect(r.body.created.map((x: any) => x.deviceId)).toEqual(['drone-002', 'drone-003', 'drone-004', 'drone-005', 'buoy-1']);
    expect(r.body.errors.map((e: any) => e.line)).toEqual([7, 8]);
    for (const x of r.body.created) tokens[x.deviceId] = x.token;

    const list = await c.get(`/api/events/${ev.id}/devices`);
    expect(list.body.devices).toHaveLength(6);
    expect(JSON.stringify(list.body)).not.toContain(tokens['drone-001']); // tokens never listed

    expect((await c.post(`/api/events/${ev.id}/devices/drone-003/revoke`)).status).toBe(200);
  });

  it('ingests over REST with durable ack, idempotency, duplicates, batches and validation', async () => {
    const tok = tokens['drone-001'];
    const t = Date.now();
    const msg = (id: string, offsetS: number, extra: object = {}) => ({
      message_id: id, device_id: 'drone-001', timestamp: new Date(t + offsetS * 1000).toISOString(),
      latitude: CENTER.lat + 0.01, longitude: CENTER.lon + 0.01, battery: 90, temperature: 25, ...extra,
    });

    const one = await ingest(ev.slug, tok, msg('m-1', 0, { note: 'extra field kept' }));
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ accepted: 1, duplicates: 0, rejected: 0 });

    // Retried delivery is idempotent.
    const again = await ingest(ev.slug, tok, msg('m-1', 0));
    expect(again.body).toMatchObject({ accepted: 0, duplicates: 1 });

    // Batch with an invalid message, an in-batch duplicate and a wrong device id.
    const batch = await ingest(ev.slug, tok, { messages: [msg('m-2', 1), msg('m-3', 2, { battery: 150 }), msg('m-2', 1), msg('m-4', 3, { device_id: 'drone-002' })] });
    expect(batch.status).toBe(200);
    expect(batch.body.results.map((r: any) => r.status)).toEqual(['accepted', 'rejected', 'duplicate', 'rejected']);
    expect(batch.body.results[1].errors[0]).toMatch(/battery: 150 above maximum 100/);

    // Envelope and auth errors.
    expect((await ingest(ev.slug, 'cxd_wrong', msg('x', 0))).status).toBe(401);
    expect((await ingest(ev.slug, tokens['drone-003'], msg('x', 0))).status).toBe(401); // revoked
    expect((await ingest('no-such-event', tok, msg('x', 0))).status).toBe(404);
    expect((await ingest(ev.slug, tok, [])).status).toBe(400);
    expect((await ingest(ev.slug, tok, Array.from({ length: 501 }, (_, i) => msg(`b${i}`, 0)))).status).toBe(413);
    const old = await ingest(ev.slug, tok, msg('too-old', -7200));
    expect(old.body.results[0].errors[0]).toMatch(/before the event window/);

    const rejected = await c.get(`/api/events/${ev.id}/rejected`);
    expect(rejected.body.rejected.length).toBeGreaterThanOrEqual(3);
  });

  it('handles out-of-order delivery by measurement time', async () => {
    const tok = tokens['drone-004'];
    const base = Date.now() - 30_000;
    const at = (s: number) => new Date(base + s * 1000).toISOString();
    const devState = async () => (await c.get(`/api/events/${ev.id}/state`)).body.devices.find((v: any) => v.deviceId === 'drone-004');
    expect((await ingest(ev.slug, tok, { message_id: 'ooo-new', timestamp: at(10), latitude: 10.4, longitude: 124.0 })).body.accepted).toBe(1);
    await waitFor(async () => (await devState())?.lastMeasuredAt, 20_000, 200, 'first message processed');
    // An older measurement arrives late (e.g. buffered upload) and must not move the device back.
    expect((await ingest(ev.slug, tok, { message_id: 'ooo-old', timestamp: at(5), latitude: 10.0, longitude: 123.0 })).body.accepted).toBe(1);
    const dev = await waitFor(async () => {
      const s = await c.get(`/api/events/${ev.id}/state`);
      const x = s.body.devices.find((v: any) => v.deviceId === 'drone-004');
      return s.body.counts.pending === 0 && x?.lateCount >= 1 ? x : null;
    }, 20_000, 300, 'worker to process');
    expect(dev.position).toMatchObject({ lat: 10.4, lon: 124.0, source: 'telemetry' });
    expect(new Date(dev.lastMeasuredAt).toISOString()).toBe(at(10));
  });

  it('raises geofence enter/exit and threshold alerts', async () => {
    const g = await c.post(`/api/events/${ev.id}/geofences`, { name: 'Launch zone', coordinates: SQUARE });
    expect(g.status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/geofences`, { name: 'bowtie', coordinates: [[0, 0], [1, 1], [1, 0], [0, 1]] })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/rules`, { name: 'bad', field: 'flight_mode', op: '>', threshold: 1 })).status).toBe(400);
    const rule = await c.post(`/api/events/${ev.id}/rules`, { name: 'Overheat', field: 'temperature', op: '>', threshold: 40 });
    expect(rule.status).toBe(201);

    const tok = tokens['drone-005'];
    const base = Date.now() - 20_000;
    const at = (s: number) => new Date(base + s * 1000).toISOString();
    const r = await ingest(ev.slug, tok, { messages: [
      { message_id: 'gf-1', timestamp: at(1), latitude: CENTER.lat + 0.01, longitude: CENTER.lon, temperature: 30 }, // outside
      { message_id: 'gf-2', timestamp: at(2), latitude: CENTER.lat, longitude: CENTER.lon, temperature: 45 },        // enter + overheat
      { message_id: 'gf-3', timestamp: at(3), latitude: CENTER.lat + 0.01, longitude: CENTER.lon, temperature: 46 }, // exit (still hot, no new alert)
    ] });
    expect(r.body.accepted).toBe(3);
    const alerts = await waitFor(async () => {
      const a = await c.get(`/api/events/${ev.id}/alerts`);
      const kinds = a.body.alerts.filter((x: any) => x.deviceId === 'drone-005').map((x: any) => x.kind);
      return kinds.includes('geofence_enter') && kinds.includes('geofence_exit') && kinds.includes('threshold') ? a.body.alerts : null;
    }, 20_000, 300, 'alerts');
    expect(alerts.filter((a: any) => a.kind === 'threshold')).toHaveLength(1);
    expect(alerts.find((a: any) => a.kind === 'threshold').message).toMatch(/temperature = 45/);
  });

  it('drives telemetry through the real pipeline with the simulator', async () => {
    const stats = await runSimulation({
      apiUrl: API, slug: ev.slug, center: CENTER, steps: 30, stepSeconds: 1, batchSize: 7,
      devices: [{ deviceId: 'drone-002', token: tokens['drone-002'] }, { deviceId: 'drone-001', token: tokens['drone-001'] }],
      duplicateRate: 0.15, outOfOrderRate: 0.2, offline: { deviceIndex: 0, fromStep: 5, toStep: 15 }, seed: 7,
    });
    expect(stats.errors).toEqual([]);
    expect(stats.rejected).toBe(0);
    expect(stats.accepted).toBe(60);
    expect(stats.duplicates).toBeGreaterThan(0);
    const state = await waitFor(async () => {
      const s = await c.get(`/api/events/${ev.id}/state`);
      return s.body.counts.pending === 0 ? s.body : null;
    }, 30_000, 300, 'simulated telemetry to be processed');
    const d2 = state.devices.find((x: any) => x.deviceId === 'drone-002');
    expect(d2.position.source).toBe('telemetry');
    expect(d2.messageCount).toBe(30);
    const buoy = state.devices.find((x: any) => x.deviceId === 'buoy-1');
    expect(buoy.position).toMatchObject({ lat: 10.32, lon: 123.98, source: 'manual' });
    const detail = await c.get(`/api/events/${ev.id}/telemetry?device=drone-002&limit=5`);
    expect(detail.body.messages).toHaveLength(5);
  });

  it('exports raw JSONL (payload + envelope) and CSV', async () => {
    const state = (await c.get(`/api/events/${ev.id}/state`)).body;
    const jsonl = await c.raw(`/api/events/${ev.id}/export.jsonl`);
    expect(jsonl.status).toBe(200);
    expect(jsonl.headers.get('content-disposition')).toMatch(/\.jsonl"/);
    const lines = (await jsonl.text()).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.length).toBe(state.counts.accepted);
    const first = lines.find((l) => l.envelope.message_id === 'm-1');
    expect(first.envelope).toMatchObject({ event: ev.slug, device_id: 'drone-001', is_test: false });
    expect(first.envelope.received_at).toBeTruthy();
    expect(first.payload.note).toBe('extra field kept'); // original payload preserved

    const csv = await c.raw(`/api/events/${ev.id}/export.csv`);
    const rows = (await csv.text()).trim().split('\n');
    expect(rows[0]).toBe('event,device_id,message_id,measured_at,received_at,schema_version,is_test,latitude,longitude,altitude,battery,speed,temperature,flight_mode,armed,extra_json');
    expect(rows.length).toBe(state.counts.accepted + 1);
    expect(rows.find((r) => r.includes(',m-1,'))).toMatch(/note/);
  });

  it('measures per-event container memory', async () => {
    await sleep(1500);
    measurements.dbMemMiB = await containerMemMiB(names.db);
    measurements.workerMemMiB = await containerMemMiB(names.worker);
    expect(measurements.dbMemMiB as number).toBeGreaterThan(0);
  });

  it('destroys the event on request, verifies removal and issues a receipt', async () => {
    expect((await c.post(`/api/events/${ev.id}/destroy`, { confirmSlug: 'nope' })).status).toBe(400);
    const t0 = Date.now();
    expect((await c.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })).status).toBe(202);
    const done = await waitForState(c, ev.id, ['destroyed'], 60_000);
    measurements.teardownWallMs = Date.now() - t0;
    measurements.teardownMs = done.teardownMs;

    for (const [kind, name] of [['container', names.db], ['container', names.worker], ['network', names.network], ['volume', names.volume]] as const) {
      expect(await dockerExists(kind, name), `${kind} ${name} removed`).toBe(false);
    }
    const labelled = await docker.listContainers({ all: true, filters: { label: [`io.conspectus.event=${ev.id}`] } });
    expect(labelled).toHaveLength(0);

    const r = done.deletionReceipt;
    expect(r.trigger).toBe('owner_request');
    expect(r.steps.every((s: any) => s.verified)).toBe(true);
    expect(r.steps.map((s: any) => s.resource)).toEqual(expect.arrayContaining([names.db, names.worker, names.network, names.volume]));

    // Ingestion and research APIs are closed; destroy is not repeatable.
    expect((await ingest(ev.slug, tokens['drone-001'], { message_id: 'late', timestamp: new Date().toISOString() })).status).toBe(404);
    expect((await c.get(`/api/events/${ev.id}/state`)).status).toBe(409);
    expect((await c.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })).status).toBe(409);

    // A destroyed environment is never recreated by stale work.
    await sleep(5000);
    expect((await c.get(`/api/events/${ev.id}`)).body.event.state).toBe('destroyed');
    expect(await dockerExists('container', names.db)).toBe(false);
  });

  it('destroys automatically at expiration (post-event window elapsed)', async () => {
    const slug = uniq('exp');
    const now = Date.now();
    const res = await c.post('/api/events', {
      // 60 s window so the event still goes live when provisioning is slow on a loaded host.
      name: 'Expiry test', slug, startsAt: new Date(now + 3000), endsAt: new Date(now + 60_000), preflightSeconds: 120, postEventSeconds: 5,
    });
    expect(res.status).toBe(201);
    const live = await waitForState(c, res.body.event.id, ['preflight', 'active', 'post_event']);
    const n = await resourceNamesFor(live.id);
    expect(await dockerExists('container', n.db)).toBe(true);
    const done = await waitForState(c, live.id, ['destroyed'], 90_000);
    expect(done.deletionReceipt.trigger).toBe('automatic_expiry');
    for (const [kind, name] of [['container', n.db], ['container', n.worker], ['network', n.network], ['volume', n.volume]] as const) {
      expect(await dockerExists(kind, name)).toBe(false);
    }
  });
});
