/**
 * Live acceptance test against a real deployment (S29b/S31). Runs the researcher lifecycle over the PUBLIC URL:
 * create an event, provision, ingest over REST, WebSocket and MQTT over TLS on the event host, alerts, exports,
 * a PDF report and the archive, then destroy and verify the signed deletion receipt. Prints timings as JSON.
 *
 *   docker compose run --rm -e LIVE_BASE=https://conspectus.cyclebyte.dev -e LIVE_SESSION=<cookie value> \
 *     test node scripts/live-acceptance.ts
 *
 * LIVE_SESSION is a session for a dedicated test account (never a real person's). The script destroys its event.
 */
import mqtt from 'mqtt';
import { createPublicKey, verify } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = (process.env.LIVE_BASE ?? '').replace(/\/$/, '');
const SESSION = process.env.LIVE_SESSION ?? '';
if (!BASE || !SESSION) { console.error('set LIVE_BASE and LIVE_SESSION'); process.exit(2); }
const DOMAIN = new URL(BASE).hostname;
const cookie = `cx_session=${SESSION}`;
const results: Record<string, unknown> = { base: BASE, startedAt: new Date().toISOString() };
const checks: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { checks.push({ name, ok, detail }); console.log(`${ok ? '  ok  ' : '  FAIL'}  ${name}${detail ? ` (${detail})` : ''}`); };

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(`${BASE}${path}`, { method, headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let b: any = t; try { b = JSON.parse(t); } catch { /* text */ }
  return { status: r.status, body: b };
}
async function until<T>(what: string, fn: () => Promise<T | null | false | undefined>, ms: number, every = 1000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v as T; await sleep(every); }
  throw new Error(`timed out: ${what}`);
}
const canon = (v: any): string => v === null || typeof v !== 'object' ? JSON.stringify(v)
  : Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;

let eventId = '';
let slug = '';
try {
  const me = await api('GET', '/api/auth/me');
  check('session works over HTTPS', me.status === 200, me.body?.user?.email);

  // Event: starts in 5 s, ends in 30 min, no preflight (production accepts preflightDays only; preflightSeconds is dev-only).
  slug = `live-${Date.now().toString(36)}`;
  const t0 = Date.now();
  const created = await api('POST', '/api/events', { name: 'Live acceptance', slug, startsAt: new Date(Date.now() + 5000), endsAt: new Date(Date.now() + 30 * 60_000), preflightDays: 0, expectedDevices: 3, expectedIntervalSeconds: 10 });
  check('event created', created.status === 201, created.status === 201 ? '201' : `${created.status} ${JSON.stringify(created.body).slice(0, 300)}`);
  if (created.status !== 201) throw new Error('event creation refused');
  eventId = created.body.event.id;
  const live = await until('provisioning', async () => { const e = (await api('GET', `/api/events/${eventId}`)).body.event; if (e.state === 'failed') throw new Error(e.lastError); return ['preflight', 'active'].includes(e.state) ? e : null; }, 180_000, 500);
  results.provisionWallMs = Date.now() - t0;
  results.provisionMs = live.provisionMs ?? null;
  check('event stack provisioned', true, `${results.provisionWallMs} ms wall`);

  await api('PUT', `/api/events/${eventId}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temperature', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
  const tokens: Record<string, string> = {};
  for (const d of ['rest-1', 'ws-1', 'mqtt-1']) tokens[d] = (await api('POST', `/api/events/${eventId}/devices`, { deviceId: d })).body.device.token;
  const center = { lat: 37.7749, lon: -122.4194 };
  const sq = [[center.lon - 0.002, center.lat - 0.002], [center.lon + 0.002, center.lat - 0.002], [center.lon + 0.002, center.lat + 0.002], [center.lon - 0.002, center.lat + 0.002]];
  check('geofence created', (await api('POST', `/api/events/${eventId}/geofences`, { name: 'Zone', coordinates: sq })).status === 201);
  check('threshold rule created', (await api('POST', `/api/events/${eventId}/rules`, { name: 'Hot', field: 'temperature', op: '>', threshold: 40 })).status === 201);

  const host = `https://${slug}.${DOMAIN}`;
  // Readings are accepted from the event's start (no preflight here), so stamp them just after it.
  const startMs = new Date(live.startsAt ?? created.body.event.startsAt).getTime();
  const ts = (offsetS: number) => new Date(startMs + 1000 + offsetS * 1000).toISOString();

  // REST on the event host: outside, then inside + hot (geofence enter + threshold), 10 s apart (free tier).
  const rt = Date.now();
  const rest = await fetch(`${host}/api/v1/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens['rest-1']}` },
    body: JSON.stringify({ messages: [
      { message_id: 'r1', timestamp: ts(0), lat: center.lat + 0.01, lon: center.lon, temperature: 20 },
      { message_id: 'r2', timestamp: ts(10), lat: center.lat, lon: center.lon, temperature: 45 },
    ] }) });
  const restBody: any = await rest.json();
  results.restMs = Date.now() - rt;
  check('REST ingestion over HTTPS (event host)', rest.status === 200 && restBody.accepted === 2, `${rest.status}, accepted ${restBody.accepted}, ${results.restMs} ms${restBody.accepted === 2 ? '' : ` ${JSON.stringify(restBody.results ?? restBody).slice(0, 300)}`}`);
  const dup = await fetch(`${host}/api/v1/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens['rest-1']}` }, body: JSON.stringify({ message_id: 'r2', timestamp: ts(10), lat: center.lat, lon: center.lon, temperature: 45 }) });
  check('duplicate reported, not stored twice', ((await dup.json()) as any).duplicates === 1);

  // WebSocket over TLS on the event host (token in the upgrade header).
  const wsAck = await new Promise<any>((resolve, reject) => {
    const ws = new (globalThis as any).WebSocket(`wss://${slug}.${DOMAIN}/api/v1/ws`, { headers: { authorization: `Bearer ${tokens['ws-1']}` } });
    const timer = setTimeout(() => reject(new Error('ws timeout')), 20_000);
    ws.addEventListener('message', (e: any) => {
      const f = JSON.parse(String(e.data));
      if (f.type === 'ready') ws.send(JSON.stringify({ type: 'telemetry', ref: 'w1', messages: [{ message_id: 'w1', timestamp: ts(0), lat: center.lat + 0.001, lon: center.lon + 0.001, temperature: 21 }] }));
      if (f.type === 'ack') { clearTimeout(timer); ws.close(); resolve(f); }
    });
    ws.addEventListener('error', (e: any) => { clearTimeout(timer); reject(new Error(`ws error ${e.message ?? ''}`)); });
  });
  check('WebSocket ingestion over TLS (event host)', wsAck.accepted === 1 || wsAck.results?.[0]?.status === 'accepted', JSON.stringify(wsAck).slice(0, 120));

  // MQTT over TLS on 8883 (QoS 1: PUBACK only after commit), ack on the ack topic.
  const mt = Date.now();
  const client = await mqtt.connectAsync(`mqtts://${slug}.${DOMAIN}:8883`, { username: slug, password: tokens['mqtt-1'], clientId: 'mqtt-1', servername: `${slug}.${DOMAIN}`, connectTimeout: 15_000, reconnectPeriod: 0 });
  const ackP = new Promise<any>((resolve) => client.on('message', (_t, p) => resolve(JSON.parse(p.toString()))));
  await client.subscribeAsync(`conspectus/v1/${slug}/devices/mqtt-1/ack`, { qos: 1 });
  await client.publishAsync(`conspectus/v1/${slug}/devices/mqtt-1/telemetry`, JSON.stringify({ message_id: 'm1', timestamp: ts(0), lat: center.lat - 0.001, lon: center.lon, temperature: 22 }), { qos: 1 });
  const mqttAck = await Promise.race([ackP, sleep(15_000).then(() => null)]);
  results.mqttMs = Date.now() - mt;
  await client.endAsync();
  check('MQTT over TLS on 8883, PUBACK after commit', mqttAck?.accepted === 1, `${results.mqttMs} ms incl. connect`);

  const state = await until('processing', async () => { const s = (await api('GET', `/api/events/${eventId}/state`)).body; return s.counts?.pending === 0 && s.counts?.accepted >= 4 ? s : null; }, 30_000);
  check('all readings processed, positions on the map', state.devices.filter((d: any) => d.position).length === 3, `accepted ${state.counts.accepted}`);
  const alerts = await until('alerts', async () => { const a = (await api('GET', `/api/events/${eventId}/alerts`)).body.alerts ?? []; const k = a.map((x: any) => x.kind); return k.includes('geofence_enter') && k.includes('threshold') ? a : null; }, 30_000);
  check('geofence and threshold alerts raised', true, alerts.map((a: any) => a.kind).join(', '));

  const jsonl = await fetch(`${BASE}/api/events/${eventId}/export.jsonl`, { headers: { cookie } });
  const lines = (await jsonl.text()).trim().split('\n').filter(Boolean);
  check('JSONL export', jsonl.status === 200 && lines.length === 4, `${lines.length} lines`);
  const csv = await fetch(`${BASE}/api/events/${eventId}/export.csv`, { headers: { cookie } });
  check('CSV export', csv.status === 200 && (await csv.text()).trim().split('\n').length === 5);

  const rp = Date.now();
  const report = await api('POST', `/api/events/${eventId}/reports`, { includeTest: true });
  const rdone = await until('report', async () => { const r = (await api('GET', `/api/events/${eventId}/reports`)).body.reports.find((x: any) => x.id === report.body.report.id); return r && ['done', 'failed'].includes(r.status) ? r : null; }, 180_000);
  results.reportMs = Date.now() - rp;
  check('PDF report generated', rdone.status === 'done', `${rdone.pages} pages, ${results.reportMs} ms`);

  const ap = Date.now();
  const arch = await api('POST', `/api/events/${eventId}/archives`, { includeTest: true });
  const adone = await until('archive', async () => { const a = (await api('GET', `/api/events/${eventId}/archives`)).body.archives.find((x: any) => x.id === arch.body.archive.id); return a && ['done', 'failed'].includes(a.status) ? a : null; }, 300_000);
  results.archiveMs = Date.now() - ap;
  check('complete archive generated', adone.status === 'done', `${adone.sizeBytes ?? adone.bytes ?? '?'} bytes, ${results.archiveMs} ms`);

  // Destroy and verify the signed receipt.
  const dt = Date.now();
  check('destroy accepted', (await api('POST', `/api/events/${eventId}/destroy`, { confirmSlug: slug })).status === 202);
  const gone = await until('destroyed', async () => { const e = (await api('GET', `/api/events/${eventId}`)).body.event; return e.state === 'destroyed' ? e : null; }, 120_000, 500);
  results.teardownWallMs = Date.now() - dt;
  results.teardownMs = gone.teardownMs ?? null;
  const receipt = gone.deletionReceipt;
  check('every removal verified in the receipt', receipt?.steps?.length > 0 && receipt.steps.every((s: any) => s.verified), `${receipt?.steps?.length} steps`);
  const key = (await fetch(`${BASE}/api/receipts/public-key`).then((r) => r.json())) as any;
  const { signature, issuedAt: _issued, ...signed } = receipt;
  const valid = signature?.keyId === key.keyId && verify(null, Buffer.from(canon(signed)), createPublicKey(key.publicKeyPem), Buffer.from(signature.value, 'base64'));
  check('receipt signature verifies offline with the public key', !!valid);
  const late = await fetch(`${host}/api/v1/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens['rest-1']}` }, body: JSON.stringify({ message_id: 'late', timestamp: new Date().toISOString() }) });
  check('ingestion closed after destruction', late.status === 404, `${late.status}`);
  eventId = '';
} catch (e) {
  check('run completed', false, (e as Error).message);
} finally {
  if (eventId) { await api('POST', `/api/events/${eventId}/destroy`, { confirmSlug: slug }).catch(() => {}); console.log('cleanup: destroy requested'); }
  results.checks = checks;
  results.passed = checks.filter((c) => c.ok).length;
  results.failed = checks.filter((c) => !c.ok).length;
  console.log(JSON.stringify(results, null, 2));
  process.exit(results.failed ? 1 : 0);
}
