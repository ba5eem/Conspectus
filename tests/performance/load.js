// Conspectus benchmark load generator (S27). Runs in the k6 container (profile `bench`):
//   scripts/bench.sh <workload>      (prepares events and devices, samples resources, runs this, cleans up)
// The workload is chosen by WORKLOAD; event ids, slugs, device tokens and a dashboard session come from
// SETUP (a JSON file the bench driver writes). Every request goes through Traefik, like production traffic.
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/websockets';
import { setTimeout, clearTimeout, setInterval, clearInterval } from 'k6/timers';

const S = JSON.parse(open(__ENV.SETUP));
const WORKLOAD = __ENV.WORKLOAD;
const DURATION_S = Number(__ENV.DURATION_S || 180);
const RUN = __ENV.RUN_TAG || 'r';
const BASE = S.base; // http://traefik:8080
const WS_BASE = BASE.replace(/^http/, 'ws');
const HOST = S.host; // conspectus.localhost
const DEVICES = S.events.flatMap((e, ei) => e.devices.map((d, di) => ({ ...d, slug: e.slug, ei, di })));

// ---- Metrics (custom, so the summary carries per-purpose percentiles) ----
const ingestMs = new Trend('ingest_ms', true);
const ingestOk = new Counter('ingest_ok');
const ingest429 = new Counter('ingest_429');
const ingest5xx = new Counter('ingest_5xx');
const ingestOther = new Counter('ingest_other_error');
const msgsAccepted = new Counter('msgs_accepted');
const msgsSent = new Counter('msgs_sent');
const dashLatencyMs = new Trend('dash_latency_ms', true);
const dashSnapshots = new Counter('dash_snapshots');
const dashBytes = new Counter('dash_bytes');
const dashErrors = new Counter('dash_errors');
const readMs = new Trend('read_ms', true);
const readErrors = new Counter('read_errors');
const wsConnectMs = new Trend('ws_connect_ms', true);
const wsAckMs = new Trend('ws_ack_ms', true);
const wsErrors = new Counter('ws_errors');
const wsRateLimited = new Counter('ws_rate_limited');
const flushMs = new Trend('reconnect_flush_ms', true);

function message(dev, i, at) {
  const t = (at ?? Date.now()) / 1000;
  return {
    message_id: `${RUN}-${dev.deviceId}-${i}`,
    timestamp: new Date(at ?? Date.now()).toISOString(),
    lat: 10.3 + dev.ei * 0.05 + 0.002 * Math.sin(t / 60 + dev.di),
    lon: 123.9 + 0.002 * Math.cos(t / 60 + dev.di) + dev.di * 0.0004,
    temp: 24 + 3 * Math.sin(t / 300 + dev.di),
    bat: Math.max(5, 100 - (t % 36000) / 400),
  };
}

function post(dev, messages, tags) {
  const res = http.post(`${BASE}/api/v1/ingest/${dev.slug}/telemetry`, JSON.stringify({ messages }), {
    headers: { Host: HOST, 'Content-Type': 'application/json', Authorization: `Bearer ${dev.token}` },
    tags: { name: 'ingest', ...tags }, timeout: '60s',
  });
  msgsSent.add(messages.length, tags);
  ingestMs.add(res.timings.duration, tags);
  if (res.status === 200 || res.status === 202) {
    ingestOk.add(1, tags);
    try { msgsAccepted.add((res.json('accepted') ?? 0) + (res.json('duplicates') ?? 0), tags); } catch { /* ignore */ }
  } else if (res.status === 429) ingest429.add(1, tags);
  else if (res.status >= 500 || res.status === 0) ingest5xx.add(1, tags);
  else ingestOther.add(1, tags);
  return res;
}

// ---- Scenario builders ----
function steady(intervalS, devices, startTime = '0s', duration = DURATION_S) {
  return {
    executor: 'constant-arrival-rate', exec: 'steadyDevice', startTime,
    rate: devices.length, timeUnit: `${intervalS}s`, duration: `${duration}s`,
    preAllocatedVUs: Math.min(devices.length, 60), maxVUs: devices.length * 2,
    env: { DEVS: devices.map((d) => DEVICES.indexOf(d)).join(',') }, tags: { flow: 'steady' },
  };
}
const viewers = (n, eventIndex = 0) => ({
  executor: 'per-vu-iterations', exec: 'viewer', vus: n, iterations: 1, maxDuration: `${DURATION_S + 60}s`,
  env: { EVENT_INDEX: String(eventIndex) }, tags: { flow: 'viewer' },
});
const readers = (vus, eventIndex = 0) => ({
  executor: 'constant-vus', exec: 'reader', vus, duration: `${DURATION_S}s`,
  env: { EVENT_INDEX: String(eventIndex) }, tags: { flow: 'reader' },
});
const ev0 = DEVICES.filter((d) => d.ei === 0);
const ev1 = DEVICES.filter((d) => d.ei === 1);

const W = {
  steady1s: { devices: steady(1, ev0) },
  steady5s: { devices: steady(5, ev0) },
  twoevents: { a: steady(1, ev0), b: steady(1, ev1) },
  viewers: { devices: steady(1, ev0), viewers: viewers(Number(__ENV.VIEWERS || 20)) },
  burst: {
    background: steady(5, ev0, '0s', 100),
    burst_small: { executor: 'shared-iterations', exec: 'burstDevice', vus: ev0.length, iterations: ev0.length, startTime: '10s', maxDuration: '40s', env: { BATCH: '25' }, tags: { flow: 'burst', size: 'small' } },
    burst_large: { executor: 'shared-iterations', exec: 'burstDevice', vus: ev0.length, iterations: ev0.length, startTime: '50s', maxDuration: '40s', env: { BATCH: '100' }, tags: { flow: 'burst', size: 'large' } },
  },
  reconnect: { devices: { executor: 'per-vu-iterations', exec: 'reconnectDevice', vus: ev0.length, iterations: 1, maxDuration: '240s', tags: { flow: 'reconnect' } } },
  history: { devices: steady(5, ev0), viewers: viewers(10), readers: readers(10) },
  exports: { devices: steady(5, ev0), downloads: { executor: 'per-vu-iterations', exec: 'downloader', vus: 6, iterations: 2, maxDuration: `${DURATION_S}s`, tags: { flow: 'export' } } },
  demo: { devices: steady(1, ev0), viewers: viewers(5) },
  // Free tier (S27 follow-up, ADR 0034): one reading per device every 10 s.
  free10s: { devices: steady(10, ev0), viewers: viewers(20) },
  freehistory: {
    devices: steady(10, ev0), viewers: viewers(Number(__ENV.VIEWERS || 5)),
    playback: { executor: 'constant-vus', exec: 'playbackUser', vus: Number(__ENV.PLAYBACK_USERS || 5), duration: `${DURATION_S}s`, tags: { flow: 'playback' } },
    ...(Number(__ENV.STRESS_READERS || 0) ? { readers: readers(Number(__ENV.STRESS_READERS)) } : {}),
  },
};
if (!W[WORKLOAD]) throw new Error(`unknown WORKLOAD ${WORKLOAD}; one of ${Object.keys(W).join(', ')}`);

export const options = {
  scenarios: W[WORKLOAD],
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
  discardResponseBodies: false,
  insecureSkipTLSVerify: true,
};

// ---- Executors ----
export function steadyDevice() {
  const idx = __ENV.DEVS.split(',');
  const i = exec.scenario.iterationInTest;
  const dev = DEVICES[Number(idx[i % idx.length])];
  post(dev, [message(dev, `s${i}`)], { flow: 'steady' });
}

export function burstDevice() {
  const n = Number(__ENV.BATCH);
  const dev = ev0[exec.scenario.iterationInTest % ev0.length];
  const now = Date.now();
  const size = __ENV.BATCH === '25' ? 'small' : 'large';
  // A device that buffered n readings (10 per second, e.g. a sensor catching up) and sends them at once.
  const msgs = Array.from({ length: n }, (_, k) => message(dev, `b${size}${k}`, now - (n - k) * 100));
  const res = post(dev, msgs, { flow: 'burst', size });
  check(res, { 'burst accepted or rate limited': (r) => [200, 202, 429].includes(r.status) });
}

const live = () => S.events[Number(__ENV.EVENT_INDEX || 0)];
export function viewer() {
  const ev = live();
  let newest = 0;
  const ws = new WebSocket(`${WS_BASE}/api/events/${ev.id}/live`, null, { headers: { Host: HOST, Cookie: S.cookie, Origin: S.origin } });
  const stop = setTimeout(() => ws.close(), DURATION_S * 1000);
  ws.onmessage = (e) => {
    const now = Date.now();
    dashBytes.add(e.data.length);
    let f;
    try { f = JSON.parse(e.data); } catch { dashErrors.add(1); return; }
    if (f.type !== 'snapshot') return;
    dashSnapshots.add(1);
    let m = 0;
    for (const d of f.state?.devices ?? []) { const t = d.lastMeasuredAt ? Date.parse(d.lastMeasuredAt) : 0; if (t > m) m = t; }
    // Latency of the newest reading this snapshot made visible (devices stamp readings when they send).
    if (m > newest) { if (newest) dashLatencyMs.add(now - m); newest = m; }
  };
  ws.onerror = () => { dashErrors.add(1); };
  ws.onclose = () => clearTimeout(stop);
}

export function reader() {
  const ev = live();
  const h = { headers: { Host: HOST, Cookie: S.cookie }, timeout: '60s' };
  const from = new Date(Date.now() - 2 * 3600_000).toISOString();
  const to = new Date().toISOString();
  const dev = ev.devices[Math.floor(Math.random() * ev.devices.length)].deviceId;
  const reqs = [
    ['state', `/api/events/${ev.id}/state`],
    ['history_summary', `/api/events/${ev.id}/history/summary`],
    ['history_tracks', `/api/events/${ev.id}/history/tracks?from=${from}&to=${to}`],
    ['history_at', `/api/events/${ev.id}/history/at?t=${new Date(Date.now() - 1800_000).toISOString()}`],
    ['telemetry_page', `/api/events/${ev.id}/telemetry?limit=200`],
    ['device_series', `/api/events/${ev.id}/devices/${dev}/series`],
  ];
  for (const [name, path] of reqs) {
    const r = http.get(`${BASE}${path}`, { ...h, tags: { name } });
    readMs.add(r.timings.duration, { endpoint: name });
    if (r.status !== 200) readErrors.add(1, { endpoint: name, status: String(r.status) });
  }
  sleep(1);
}

// A researcher in the Playback tab, as the UI behaves: open (summary + full-range tracks), then scrub (state at t)
// every 2 s and refresh the live state every 5 s; re-open after a minute.
export function playbackUser() {
  const ev = live();
  const h = (name) => ({ headers: { Host: HOST, Cookie: S.cookie }, timeout: '60s', tags: { name } });
  const get = (name, path) => {
    const r = http.get(`${BASE}${path}`, h(name));
    readMs.add(r.timings.duration, { endpoint: name });
    if (r.status !== 200) readErrors.add(1, { endpoint: name, status: String(r.status) });
    return r;
  };
  const now = Date.now();
  get('history_summary', `/api/events/${ev.id}/history/summary`);
  get('history_tracks', `/api/events/${ev.id}/history/tracks?from=${new Date(now - 73 * 3600_000).toISOString()}&to=${new Date(now).toISOString()}&maxPoints=3000`);
  for (let i = 0; i < 30; i++) {
    get('history_at', `/api/events/${ev.id}/history/at?t=${new Date(now - Math.random() * 72 * 3600_000).toISOString()}`);
    if (i % 3 === 0) get('state', `/api/events/${ev.id}/state`);
    sleep(2);
  }
}

export function downloader() {
  const ev = live();
  const kinds = ['export.jsonl', 'export.csv', 'export.geojson'];
  const k = kinds[(exec.vu.idInTest + exec.vu.iterationInScenario) % kinds.length];
  const r = http.get(`${BASE}/api/events/${ev.id}/${k}`, { headers: { Host: HOST, Cookie: S.cookie }, timeout: '300s', tags: { name: k }, responseType: 'none' });
  readMs.add(r.timings.duration, { endpoint: k });
  if (r.status !== 200) readErrors.add(1, { endpoint: k, status: String(r.status) });
}

// Reconnect storm: 30 s online at 1 msg/s, 60 s offline (buffering), then every device reconnects at
// the same moment, flushes its buffer (retrying after rate-limit replies like the SDKs do) and resumes.
export async function reconnectDevice() {
  const dev = ev0[(exec.vu.idInTest - 1) % ev0.length];
  const ONLINE1 = 30, OFFLINE = 60, ONLINE2 = 30;
  const t0 = Date.now();
  let seq = 0;
  const session = (seconds, phase, buffered) => new Promise((resolve) => {
    const tc = Date.now();
    const ws = new WebSocket(`${WS_BASE}/api/v1/ingest/${dev.slug}/ws`, null, { headers: { Host: HOST, Authorization: `Bearer ${dev.token}` } });
    const pending = new Map();
    let flushStart = 0, flushLeft = 0, timer = null, ticker = null;
    const send = (ref, msgs) => { pending.set(ref, { at: Date.now(), msgs }); ws.send(JSON.stringify({ type: 'telemetry', ref, messages: msgs })); };
    ws.onmessage = (e) => {
      const f = JSON.parse(e.data);
      if (f.type === 'ready') {
        wsConnectMs.add(Date.now() - tc, { phase });
        if (buffered && buffered.length) {
          flushStart = Date.now();
          for (let k = 0; k < buffered.length; k += 60) { flushLeft++; send(`f${k}`, buffered.slice(k, k + 60)); }
        }
        ticker = setInterval(() => { msgsSent.add(1, { flow: 'reconnect' }); send(`l${seq}`, [message(dev, `w${seq++}`)]); }, 1000);
        timer = setTimeout(() => { clearInterval(ticker); ws.close(); }, seconds * 1000);
        return;
      }
      const p = pending.get(f.ref);
      if (!p) return;
      pending.delete(f.ref);
      if (f.type === 'ack') {
        wsAckMs.add(Date.now() - p.at, { phase: f.ref.startsWith('f') ? 'flush' : phase });
        msgsAccepted.add((f.accepted ?? 0) + (f.duplicates ?? 0), { flow: 'reconnect' });
        if (f.ref.startsWith('f') && --flushLeft === 0) flushMs.add(Date.now() - flushStart);
      } else if (f.code === 'rate_limited') {
        wsRateLimited.add(1);
        const wait = Math.max(1, f.retry_after_s ?? 1) * 1000 + Math.random() * 1000; // jitter, like the SDK
        setTimeout(() => { if (ws.readyState === 1) send(f.ref, p.msgs); }, wait);
      } else wsErrors.add(1, { code: String(f.code) });
    };
    ws.onerror = () => wsErrors.add(1, { code: 'socket' });
    ws.onclose = () => { clearTimeout(timer); clearInterval(ticker); resolve(); };
  });
  await session(ONLINE1, 'initial');
  // Offline: readings are buffered on the device with their measurement times.
  const off0 = Date.now();
  const buffered = Array.from({ length: OFFLINE }, (_, k) => message(dev, `o${k}`, off0 + k * 1000));
  const wake = t0 + (ONLINE1 + OFFLINE) * 1000;
  await new Promise((r) => setTimeout(r, Math.max(0, wake - Date.now())));
  msgsSent.add(buffered.length, { flow: 'reconnect' });
  await session(ONLINE2, 'reconnect', buffered);
}

export function handleSummary(data) {
  return { [`${__ENV.OUT_DIR}/k6-summary.json`]: JSON.stringify(data, null, 1), stdout: `\nk6 ${WORKLOAD}: done\n` };
}
