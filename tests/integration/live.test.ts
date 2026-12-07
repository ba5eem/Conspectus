import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { API, client, destroyAll, dockerExec, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Live dashboard push (ADR 0010): owner-only WebSocket, snapshots on change, coalescing, session and lifecycle closes. */
const WS_BASE = API.replace(/^http/, 'ws');
const ORIGIN = new URL(API).origin;
const open: WebSocket[] = [];

interface Live { ws: WebSocket; snaps: any[]; closed: Promise<{ code: number; reason: string }>; next(pred?: (s: any) => boolean, what?: string, ms?: number): Promise<any> }

async function live(eventId: string, cookie: string | null, origin: string | null = ORIGIN): Promise<Live> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (origin) headers.origin = origin;
  const ws = new WebSocket(`${WS_BASE}/api/events/${eventId}/live`, { headers });
  open.push(ws);
  const snaps: any[] = [];
  let seen = 0;
  ws.on('message', (d) => { const f = JSON.parse(d.toString()); if (f.type === 'snapshot') snaps.push(f); });
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('unexpected-response', (_q, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.once('error', reject);
  });
  return {
    ws, snaps, closed,
    next(pred = () => true, what = 'snapshot', ms = 10_000) {
      return waitFor(async () => {
        for (let i = seen; i < snaps.length; i++) if (pred(snaps[i])) { seen = i + 1; return snaps[i]; }
        return null;
      }, ms, 20, what);
    },
  };
}
const refused = (p: Promise<unknown>) => p.then(() => 0, (e) => e.status ?? -1);

describe('live dashboard push', () => {
  let cookie: string;
  let c: Client;
  let a: any;
  let token: string;
  const msg = (id: string, extra: object = {}) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97, temp: 25, ...extra });

  beforeAll(async () => {
    cookie = await login('live@example.test');
    c = client(cookie);
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'live', slug: uniq('live'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    a = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(a.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${a.id}/schema`, {
      fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', max: 100 }],
      mapping: { latitude: 'lat', longitude: 'lon' },
    });
    token = (await c.post(`/api/events/${a.id}/devices`, { deviceId: 'p1' })).body.device.token;
  });
  afterAll(async () => {
    for (const ws of open) ws.terminate();
    await destroyAll(c);
  });

  it('refuses anonymous, foreign-origin, other users and events that are not live', async () => {
    expect(await refused(live(a.id, null))).toBe(401);
    expect(await refused(live(a.id, cookie, 'https://evil.example'))).toBe(403);
    const other = await login('live-other@example.test');
    expect(await refused(live(a.id, other))).toBe(404);
    expect(await refused(live('00000000-0000-4000-8000-000000000000', cookie))).toBe(404);
    const later = await c.post('/api/events', { name: 'later', slug: uniq('later'), startsAt: new Date(Date.now() + 30 * 86400_000), endsAt: new Date(Date.now() + 31 * 86400_000) });
    expect(later.status).toBe(201);
    expect(await refused(live(later.body.event.id, cookie))).toBe(409);
    await c.post(`/api/events/${later.body.event.id}/destroy`, { confirmSlug: later.body.event.slug });
  });

  it('sends an initial snapshot identical in shape to GET /state', async () => {
    const l = await live(a.id, cookie);
    const first = await l.next();
    const polled = (await c.get(`/api/events/${a.id}/state`)).body;
    expect(first.state.event.id).toBe(a.id);
    expect(first.state.devices.map((d: any) => d.deviceId)).toEqual(polled.devices.map((d: any) => d.deviceId));
    expect(first.state.counts).toEqual(polled.counts);
    expect(Array.isArray(first.alerts)).toBe(true);
    l.ws.close();
  });

  it('pushes ingestion, worker processing and alerts without polling', async () => {
    const l = await live(a.id, cookie);
    const base = (await l.next()).state.counts.accepted;
    const t0 = Date.now();
    expect((await ingest(a.slug, token, msg('lv-1'))).body.accepted).toBe(1);
    await l.next((s) => s.state.counts.accepted === base + 1, 'accepted count pushed', 5000);
    const latency = Date.now() - t0;
    // The worker may finish within the same debounce window, so the latest snapshot can already carry it.
    const placed = await waitFor(async () => {
      const s = l.snaps.at(-1);
      return s?.state.devices.find((d: any) => d.deviceId === 'p1')?.position?.source === 'telemetry' ? s : null;
    }, 5000, 20, 'position pushed');
    expect(placed.state.devices.find((d: any) => d.deviceId === 'p1').position).toMatchObject({ lat: 10.31, lon: 123.97 });
    // Well under the 2 s polling interval it replaces (debounce is 200 ms).
    expect(latency).toBeLessThan(1500);

    await c.post(`/api/events/${a.id}/rules`, { name: 'hot', field: 'temp', op: '>', threshold: 50 });
    await ingest(a.slug, token, msg('lv-2', { temp: 80 }));
    const alerted = await l.next((s) => s.alerts.some((x: any) => x.kind === 'threshold' && x.deviceId === 'p1'), 'alert pushed', 5000);
    expect(alerted.state.counts.alerts).toBeGreaterThan(0);

    // Registering a device is a change too.
    await c.post(`/api/events/${a.id}/devices`, { deviceId: 'p2' });
    await l.next((s) => s.state.devices.some((d: any) => d.deviceId === 'p2'), 'new device pushed', 5000);
    l.ws.close();
  });

  it('coalesces bursts and fans out one snapshot stream to every open dashboard', async () => {
    const l1 = await live(a.id, cookie);
    const l2 = await live(a.id, cookie);
    const base = (await l1.next()).state.counts.accepted;
    await l2.next();
    const before = l1.snaps.length;
    await Promise.all(Array.from({ length: 30 }, (_, i) => ingest(a.slug, token, msg(`burst-${i}`))));
    await l1.next((s) => s.state.counts.accepted === base + 30 && s.state.counts.pending === 0, 'burst settled', 10_000);
    await l2.next((s) => s.state.counts.accepted === base + 30 && s.state.counts.pending === 0, 'burst settled (2nd dashboard)', 10_000);
    const sent = l1.snaps.length - before;
    expect(sent).toBeGreaterThan(0);
    expect(sent).toBeLessThan(30); // 30 requests and 30+ worker statements, far fewer snapshots
    l1.ws.close(); l2.ws.close();
  });

  // #62: established connections follow the same access decision as HTTP requests, re-checked every few seconds.
  describe('access changes close established connections, as HTTP refuses them', () => {
    const pg = (q: string) => dockerExec('conspectus-postgres-1', ['psql', '-U', 'conspectus', '-d', 'conspectus', '-tAc', q]);
    const MEMBER = 'live-observer@example.test';
    let mc: string;
    beforeAll(async () => {
      await c.post(`/api/events/${a.id}/members`, { email: MEMBER, role: 'observer' });
      mc = await login(MEMBER);
    });

    it('dashboard allowlist change: 4403, and HTTP is refused too', async () => {
      const l = await live(a.id, mc);
      await l.next();
      // Set directly: the API refuses a list that excludes the caller's own network (owner lockout).
      await pg(`UPDATE events SET dashboard_cidrs = '{198.51.100.0/24}' WHERE id = '${a.id}'`);
      try {
        expect(await l.closed).toMatchObject({ code: 4403, reason: 'ip_not_allowed' });
        expect((await client(mc).get(`/api/events/${a.id}/state`)).status).toBe(403);
        expect(await refused(live(a.id, mc))).toBe(403);
      } finally {
        await pg(`UPDATE events SET dashboard_cidrs = '{}' WHERE id = '${a.id}'`);
      }
    });

    it('account suspension: 4401', async () => {
      const l = await live(a.id, mc);
      await l.next();
      await pg(`UPDATE users SET suspended_at = now() WHERE email = '${MEMBER}'`);
      try {
        expect((await l.closed).code).toBe(4401);
        expect((await client(mc).get(`/api/events/${a.id}/state`)).status).toBe(401);
      } finally {
        await pg(`UPDATE users SET suspended_at = NULL WHERE email = '${MEMBER}'`);
      }
    });

    it('removal from the event: 4401, and HTTP answers 404', async () => {
      const l = await live(a.id, mc);
      await l.next();
      expect((await c.del(`/api/events/${a.id}/members/${encodeURIComponent(MEMBER)}`)).status).toBe(200);
      expect((await l.closed).code).toBe(4401);
      expect((await client(mc).get(`/api/events/${a.id}/state`)).status).toBe(404);
    });
  });

  it('closes with 4401 when the session ends', async () => {
    const second = await login('live@example.test');
    const l = await live(a.id, second);
    await l.next();
    await client(second).post('/api/auth/logout');
    expect((await l.closed).code).toBe(4401);
    expect(await refused(live(a.id, second))).toBe(401);
  });

  it('closes with 4409 when the event is destroyed', async () => {
    const l = await live(a.id, cookie);
    await l.next();
    await c.post(`/api/events/${a.id}/destroy`, { confirmSlug: a.slug });
    expect(await l.closed).toMatchObject({ code: 4409 });
    await waitForState(c, a.id, ['destroyed'], 60_000);
    expect(await refused(live(a.id, cookie))).toBe(409);
  });
});
