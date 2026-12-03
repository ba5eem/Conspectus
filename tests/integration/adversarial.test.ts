import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, client, destroyAll, docker, ingest, login, readCode, requestCode, uniq, waitForState, type Client } from '../helpers.ts';

/**
 * Adversarial suite (S28, docs/THREAT-MODEL.md): hostile input on every untrusted surface must be refused
 * with a 4xx (never a 5xx or a crash), must not reach other events, and must never appear in logs.
 */
const SCHEMA = { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'note', type: 'string' }, { name: 'temp', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } };
const MARKER = `cx-adv-secret-${Date.now()}`; // a value that must never appear in any log

const raw = (path: string, init: RequestInit) => fetch(`${API}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text() }));
const json = (token: string) => ({ 'content-type': 'application/json', authorization: `Bearer ${token}` });

async function containerLogs(service: string, sinceSec: number): Promise<string> {
  const list = await docker.listContainers({ filters: { label: ['com.docker.compose.project=conspectus', `com.docker.compose.service=${service}`] } });
  let out = '';
  for (const c of list) {
    const buf = await docker.getContainer(c.Id).logs({ stdout: true, stderr: true, since: sinceSec, follow: false }) as unknown as Buffer;
    out += buf.toString('utf8');
  }
  return out;
}

describe('adversarial input', () => {
  let c: Client;
  let cookie: string;
  let ev: any;
  let token: string;
  const since = Math.floor(Date.now() / 1000) - 1;

  beforeAll(async () => {
    cookie = await login('adversarial@example.test');
    c = client(cookie);
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Adversarial', slug: uniq('adv'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await c.put(`/api/events/${ev.id}/schema`, SCHEMA);
    token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'adv-1', name: 'Adversary' })).body.device.token;
    expect(token).toMatch(/^cxd_/);
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('refuses prototype-pollution keys in JSON bodies (ingestion and control plane)', async () => {
    for (const body of ['{"message_id":"p1","temp":1,"__proto__":{"polluted":true}}', '{"message_id":"p2","constructor":{"prototype":{"polluted":true}}}']) {
      const r = await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(token), body });
      expect(r.status).toBe(400);
    }
    const r2 = await raw(`/api/events/${ev.id}/groups`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{"name":"g","__proto__":{"x":1}}' });
    expect(r2.status).toBeGreaterThanOrEqual(400);
    expect(r2.status).toBeLessThan(500);
    expect(({} as any).polluted).toBeUndefined();
    expect((await fetch(`${API}/healthz`)).status).toBe(200);
  });

  it('survives malformed, deeply nested and hostile-typed payloads without a server error', async () => {
    const deep = '['.repeat(20_000) + ']'.repeat(20_000);
    const cases: [string, string][] = [
      ['not json', '{"message_id": "x",'],
      ['deep array', deep],
      ['deep batch', `{"messages":[{"message_id":"db1","deep":${deep}}]}`],
      ['deep object', `{"message_id":"d1","note":${'{"a":'.repeat(5_000)}1${'}'.repeat(5_000)}}`],
      ['NaN literal', '{"message_id":"n1","temp":NaN}'],
      ['huge number', `{"message_id":"h1","temp":1e400}`],
      ['wrong types', '{"message_id":{"$gt":""},"temp":"DROP TABLE telemetry;","lat":"x","lon":[]}'],
      ['null body', 'null'],
    ];
    for (const [what, body] of cases) {
      const r = await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(token), body });
      expect(r.status, `${what}: ${r.text.slice(0, 200)}`).toBeLessThan(500);
    }
    // SQL and markup in string fields are data: stored verbatim, the table still exists.
    const evil = `'); DROP TABLE telemetry; -- <script>alert(1)</script>`;
    const ok = await ingest(ev.slug, token, { message_id: 'sql-1', timestamp: new Date().toISOString(), note: evil, temp: 1, lat: 1, lon: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.accepted).toBe(1);
    const rows = (await c.get(`/api/events/${ev.id}/telemetry?limit=50`)).body;
    expect(JSON.stringify(rows)).toContain('DROP TABLE telemetry');
    expect((await fetch(`${API}/healthz`)).status).toBe(200);
  });

  it('refuses oversized bodies and batches, and unknown content types', async () => {
    const big = JSON.stringify({ message_id: 'big', note: 'x'.repeat(2.5 * 1024 * 1024) });
    expect((await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(token), body: big })).status).toBe(413);
    const batch = Array.from({ length: 501 }, (_, i) => ({ message_id: `b${i}`, temp: i }));
    expect((await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(token), body: JSON.stringify(batch) })).status).toBe(413);
    // Control-plane routes keep the 1 MiB default.
    expect((await c.post(`/api/events/${ev.id}/groups`, { name: 'g', description: 'x'.repeat(1.2 * 1024 * 1024) })).status).toBe(413);
    expect((await raw(`/api/v1/ingest/${ev.slug}/enroll`, { method: 'POST', headers: json('cxe_x'), body: JSON.stringify({ deviceId: 'x', name: 'y'.repeat(20_000) }) })).status).toBe(413);
    const xml = await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: { 'content-type': 'application/xml', authorization: `Bearer ${token}` }, body: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' });
    expect(xml.status).toBe(415);
    expect(xml.text).not.toContain('root:');
  });

  it('refuses oversized WebSocket frames by closing the connection', async () => {
    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/v1/ingest/${ev.slug}/ws`);
    const closed = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    ws.send(JSON.stringify({ type: 'auth', token }));
    ws.send('x'.repeat(1_100_000));
    const code = await Promise.race([closed, new Promise<number>((r) => setTimeout(() => r(-1), 10_000))]);
    expect([1006, 1009]).toContain(code); // 1009 "message too big", or 1006 when the socket is torn down first
    expect((await fetch(`${API}/healthz`)).status).toBe(200);
  });

  it('neutralizes spreadsheet formulas from CSV device imports in CSV exports', async () => {
    const csv = 'device_id,name,description\nformula-1,"=HYPERLINK(""http://evil.test"",""x"")",@SUM(1+1)\nformula-2,+cmd|calc,-2+3\n';
    const r = await c.post(`/api/events/${ev.id}/devices/csv`, csv);
    expect(r.status).toBe(201);
    const f1 = r.body.created.find((d: any) => d.deviceId === 'formula-1');
    await ingest(ev.slug, f1.token, { message_id: 'f1', timestamp: new Date().toISOString(), note: '=1+2', temp: 1 });
    const exp = await (await c.raw(`/api/events/${ev.id}/export.csv`)).text();
    expect(exp).toContain("'=1+2");
    expect(exp).not.toMatch(/(^|,)"?=1\+2/m);
  });

  it('refuses malformed CSV and invalid geometry imports', async () => {
    expect((await c.post(`/api/events/${ev.id}/devices/csv`, 'name\nno-id-column\n')).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/devices/csv`, 'device_id\n"unterminated\n')).status).toBeLessThan(500);
    const bad = [
      { name: 'line', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } },
      { name: 'bowtie', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] } },
      { name: 'out of range', geometry: { type: 'Polygon', coordinates: [[[0, 0], [500, 0], [0, 100], [0, 0]]] } },
      { name: 'not numbers', geometry: { type: 'Polygon', coordinates: [[['a', 'b'], [1, 0], [0, 1], ['a', 'b']]] } },
    ];
    for (const g of bad) {
      const r = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [g] });
      expect(r.status, g.name).toBe(400);
    }
    const huge = Array.from({ length: 20_000 }, (_, i) => [+(Math.cos(i) * 0.01).toFixed(5), +(Math.sin(i) * 0.01).toFixed(5)]); // < 2 MiB, > vertex limit
    const r = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [{ name: 'huge', geometry: { type: 'Polygon', coordinates: [[...huge, huge[0]]] } }] });
    expect([400, 413]).toContain(r.status);
    expect((await c.get(`/api/events/${ev.id}/geofences`)).body.geofences).toHaveLength(0);
  });

  it('keeps tokens, sign-in codes and payload values out of service logs', async () => {
    // Exercise the paths most likely to log: a failed auth, an invalid payload, a valid payload and a sign-in.
    await ingest(ev.slug, token, { message_id: 'log-1', timestamp: new Date().toISOString(), note: MARKER, temp: 1 });
    await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(token), body: `{"message_id":"log-2","note":"${MARKER}",` });
    await raw(`/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: json(`cxd_${MARKER}`), body: '{}' });
    const email = `${uniq('adv-logs')}@example.test`; // fresh address: the per-email code limiter persists across runs
    const t0 = Date.now();
    await requestCode(email);
    const code = await readCode(email, t0);
    await new Promise((r) => setTimeout(r, 1500)); // let the worker process the batch
    const logs = (await Promise.all(['api', 'orchestrator'].map((s) => containerLogs(s, since)))).join('\n');
    const workers = await docker.listContainers({ filters: { label: [`io.conspectus.event=${ev.id}`] } });
    let workerLogs = '';
    for (const w of workers) workerLogs += ((await docker.getContainer(w.Id).logs({ stdout: true, stderr: true, since, follow: false })) as unknown as Buffer).toString('utf8');
    for (const text of [logs, workerLogs]) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain(MARKER);
      expect(text).not.toContain(token);
      expect(text).not.toMatch(new RegExp(`"(code|otp)"\\s*:\\s*"?${code}`));
      expect(text).not.toMatch(/cxd_[A-Za-z0-9_-]{20,}/);
      expect(text).not.toMatch(/conspectus_session=[A-Za-z0-9]/);
    }
  });
});
