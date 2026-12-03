import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { runSimulation } from '../../services/simulator/src/sim.ts';
import { API, client, destroyAll, login, uniq, waitFor, waitForState, type Client, grantEventQuota, useInternalTier } from '../helpers.ts';

/** WebSocket ingestion (ADR 0009): auth, commit-before-ack, ordering, envelope errors, revocation, isolation. */
const WS_BASE = API.replace(/^http/, 'ws');
const url = (slug: string) => `${WS_BASE}/api/v1/ingest/${slug}/ws`;
const open: WebSocket[] = [];

interface Dev { ws: WebSocket; frames: any[]; ready: any; next(pred?: (f: any) => boolean, what?: string): Promise<any>; send(obj: unknown): void; closed: Promise<{ code: number; reason: string }> }

/** Opens a connection; resolves after "ready" (or with the HTTP status if the upgrade was refused). */
async function connect(slug: string, token: string | null, mode: 'header' | 'frame' = 'header'): Promise<Dev> {
  const ws = new WebSocket(url(slug), mode === 'header' && token ? { headers: { authorization: `Bearer ${token}` } } : {});
  open.push(ws);
  const frames: any[] = [];
  let seen = 0;
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
  ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
  const dev: Dev = {
    ws, frames, ready: null, closed,
    send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
    async next(pred = () => true, what = 'frame') {
      return waitFor(async () => {
        for (let i = seen; i < frames.length; i++) if (pred(frames[i])) { seen = i + 1; return frames[i]; }
        return null;
      }, 10_000, 20, what);
    },
  };
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('unexpected-response', (_req, res) => reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { status: res.statusCode })));
    ws.once('error', reject);
  });
  if (mode === 'frame' && token !== null) dev.send({ type: 'auth', token });
  if (token !== null) dev.ready = await dev.next((f) => f.type === 'ready', 'ready');
  return dev;
}

const refused = (p: Promise<unknown>) => p.then(() => 0, (e) => e.status ?? -1);

describe('WebSocket ingestion', () => {
  let c: Client;
  let a: any;
  let b: any;
  const tok: Record<string, string> = {};
  const msg = (id: string, extra: object = {}) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97, temp: 25, ...extra });
  const stored = async (ev: any, dev: string) => (await c.get(`/api/events/${ev.id}/telemetry?device=${dev}&limit=500`)).body.messages.map((m: any) => m.messageId);

  beforeAll(async () => {
    c = client(await login('ws@example.test'));
    await grantEventQuota('ws@example.test'); // two events under one account (isolation checks)
    await destroyAll(c);
    const mk = async (slug: string) => (await c.post('/api/events', { name: slug, slug, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 })).body.event;
    a = await mk(uniq('ws-a'));
    b = await mk(uniq('ws-b'));
    a = await waitForState(c, a.id, ['preflight', 'active']);
    await useInternalTier(a.id); // dense test data (ADR 0034)
    b = await waitForState(c, b.id, ['preflight', 'active']);
    await useInternalTier(b.id); // dense test data (ADR 0034)
    for (const ev of [a, b]) {
      await c.put(`/api/events/${ev.id}/schema`, {
        fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', max: 100 }],
        mapping: { latitude: 'lat', longitude: 'lon' },
      });
    }
    const csv = await c.post(`/api/events/${a.id}/devices/csv`, 'device_id\nd1\nd2\nd3\nd4\n');
    for (const d of csv.body.created) tok[d.deviceId] = d.token;
    tok.b1 = (await c.post(`/api/events/${b.id}/devices`, { deviceId: 'b1' })).body.device.token;
  });
  afterAll(async () => {
    for (const ws of open) ws.terminate();
    await destroyAll(c);
  });

  it('exposes the WebSocket URL in the event details', async () => {
    const ev = (await c.get(`/api/events/${a.id}`)).body.event;
    expect(ev.websocketUrl).toMatch(new RegExp(`^wss?://${a.slug}\\.[^/]+/api/v1/ws$`));
  });

  it('refuses bad tokens, unknown events and tokens from another event before upgrading', async () => {
    expect(await refused(connect(a.slug, 'cxd_wrong'))).toBe(401);
    expect(await refused(connect('no-such-event', tok.d1))).toBe(404);
    expect(await refused(connect(b.slug, tok.d1))).toBe(401);
  });

  it('first-frame auth: wrong token, a non-auth first frame and silence all close with 4401', async () => {
    const bad = await connect(a.slug, null, 'frame');
    bad.send({ type: 'auth', token: 'cxd_wrong' });
    expect((await bad.closed).code).toBe(4401);

    const early = await connect(a.slug, null, 'frame');
    early.send({ type: 'telemetry', ref: 'x', messages: [msg('pre-auth-1')] });
    expect((await early.closed).code).toBe(4401);

    const silent = await connect(a.slug, null, 'frame');
    const t0 = Date.now();
    expect(await silent.closed).toMatchObject({ code: 4401, reason: 'authentication timeout' });
    expect(Date.now() - t0).toBeGreaterThan(3000);
    expect(await stored(a, 'd1')).not.toContain('pre-auth-1');
  });

  it('ack arrives only after the batch is durably stored; per-message results', async () => {
    const d1 = await connect(a.slug, tok.d1);
    expect(d1.ready).toMatchObject({ type: 'ready', event: a.slug, device_id: 'd1', max_batch: 500 });

    d1.send({ type: 'telemetry', ref: 'r1', messages: [msg('w-1')] });
    const ack1 = await d1.next((f) => f.ref === 'r1');
    // No waiting: the ack itself implies the commit already happened.
    expect(await stored(a, 'd1')).toContain('w-1');
    expect(ack1).toMatchObject({ type: 'ack', accepted: 1, duplicates: 0, rejected: 0, results: [{ message_id: 'w-1', status: 'accepted' }] });

    d1.send({ type: 'telemetry', ref: 'r2', message: msg('w-1') });
    expect(await d1.next((f) => f.ref === 'r2')).toMatchObject({ type: 'ack', accepted: 0, duplicates: 1 });

    d1.send({ type: 'telemetry', ref: 'r3', messages: [msg('w-2'), msg('w-3', { temp: 150 }), msg('w-4', { device_id: 'd2' })] });
    const ack3 = await d1.next((f) => f.ref === 'r3');
    expect(ack3.results.map((x: any) => x.status)).toEqual(['accepted', 'rejected', 'rejected']);
    expect(ack3.results[1].errors[0]).toMatch(/temp: 150 above maximum 100/);
    expect(ack3.results[2].errors[0]).toMatch(/does not match the authenticated device/);
    d1.ws.close();
  });

  it('pipelined frames are acknowledged in send order', async () => {
    const d1 = await connect(a.slug, tok.d1);
    for (let i = 0; i < 10; i++) d1.send({ type: 'telemetry', ref: `p${i}`, messages: [msg(`pipe-${i}`), msg(`pipe-${i}b`)] });
    const acks = [];
    for (let i = 0; i < 10; i++) acks.push(await d1.next((f) => f.type === 'ack'));
    expect(acks.map((x) => x.ref)).toEqual([...Array(10).keys()].map((i) => `p${i}`));
    expect(acks.every((x) => x.accepted === 2)).toBe(true);
    d1.ws.close();
  });

  it('browser-style first-frame auth, ping, and envelope errors (bad JSON, unknown type, oversized batch and frame)', async () => {
    const d4 = await connect(a.slug, tok.d4, 'frame');
    expect(d4.ready.device_id).toBe('d4');
    d4.send({ type: 'telemetry', ref: 1, messages: [msg('frame-auth-1')] });
    expect(await d4.next((f) => f.ref === 1)).toMatchObject({ type: 'ack', accepted: 1 });

    d4.send({ type: 'ping', ref: 'hb' });
    expect(await d4.next((f) => f.ref === 'hb')).toMatchObject({ type: 'pong' });
    d4.send({ type: 'auth', token: tok.d4, ref: 'again' });
    expect(await d4.next((f) => f.ref === 'again')).toMatchObject({ type: 'error', code: 'already_authenticated' });
    d4.send({ type: 'subscribe', ref: 'u' });
    expect(await d4.next((f) => f.ref === 'u')).toMatchObject({ type: 'error', code: 'unknown_type' });

    d4.send('not json{');
    expect(await d4.next((f) => f.type === 'error')).toMatchObject({ code: 'bad_frame' });
    const rejected = (await c.get(`/api/events/${a.id}/rejected`)).body.rejected;
    expect(rejected.some((r: any) => r.errors[0] === 'frame is not a JSON object')).toBe(true);

    d4.send({ type: 'telemetry', ref: 'big', messages: Array.from({ length: 501 }, (_, i) => msg(`big-${i}`)) });
    expect((await d4.next((f) => f.ref === 'big')).results[0].errors[0]).toMatch(/at most 500/);
    d4.send({ type: 'telemetry', ref: 'none', messages: [] });
    expect((await d4.next((f) => f.ref === 'none')).results[0].errors[0]).toMatch(/empty batch/);

    // A frame above the 1 MiB limit closes the connection (1009 message too big); nothing is stored. The server
    // may close while the client is still writing the frame, in which case the client sees the reset (1006)
    // before it reads the close frame; either way the connection is refused.
    d4.send({ type: 'telemetry', ref: 'huge', messages: [msg('huge-1', { pad: 'x'.repeat(1_100_000) })] });
    expect([1009, 1006]).toContain((await d4.closed).code);
    expect(await stored(a, 'd4')).not.toContain('huge-1');
  });

  it('shares the pipeline with REST: processed by the event worker and exported', async () => {
    const state = await waitFor(async () => {
      const s = (await c.get(`/api/events/${a.id}/state`)).body;
      return s.counts.pending === 0 && s.devices.find((d: any) => d.deviceId === 'd1')?.position ? s : null;
    }, 15_000, 200, 'worker processing');
    expect(state.devices.find((d: any) => d.deviceId === 'd1').position).toMatchObject({ lat: 10.31, lon: 123.97, source: 'telemetry' });
    const jsonl = await (await c.raw(`/api/events/${a.id}/export.jsonl`)).text();
    expect(jsonl).toContain('"message_id":"w-1"');
  });

  it('isolation: an event B device only reaches event B', async () => {
    const b1 = await connect(b.slug, tok.b1);
    b1.send({ type: 'telemetry', ref: 'b', messages: [msg('w-1')] });
    expect(await b1.next((f) => f.ref === 'b')).toMatchObject({ accepted: 1 }); // same message_id as event A: independent record
    expect(await refused(connect(a.slug, tok.b1))).toBe(401);
    // First-frame auth against the wrong event is refused too.
    const cross = await connect(a.slug, null, 'frame');
    cross.send({ type: 'auth', token: tok.b1 });
    expect((await cross.closed).code).toBe(4401);
    b1.ws.close();
  });

  it('revoking or rotating a device closes its live connection', async () => {
    const d3 = await connect(a.slug, tok.d3);
    expect((await c.post(`/api/events/${a.id}/devices/d3/revoke`)).status).toBe(200);
    expect((await d3.closed).code).toBe(4401);
    expect(await refused(connect(a.slug, tok.d3))).toBe(401);

    const d2 = await connect(a.slug, tok.d2);
    const rotated = await c.post(`/api/events/${a.id}/devices/d2/rotate`);
    expect((await d2.closed).code).toBe(4401);
    expect(await refused(connect(a.slug, tok.d2))).toBe(401);
    tok.d2 = rotated.body.device.token;
    const again = await connect(a.slug, tok.d2);
    expect(again.ready.device_id).toBe('d2');
    again.ws.close();
  });

  it('drives telemetry through WebSocket with the simulator', async () => {
    const stats = await runSimulation({
      apiUrl: API, protocol: 'ws', slug: a.slug, center: { lat: 10.31, lon: 123.97 }, steps: 20, stepSeconds: 1,
      devices: [{ deviceId: 'd1', token: tok.d1 }, { deviceId: 'd2', token: tok.d2 }], duplicateRate: 0.1, batchSize: 5, seed: 12,
      fields: { latitude: 'lat', longitude: 'lon' },
    });
    expect(stats.errors).toEqual([]);
    expect(stats.accepted).toBe(40);
    expect(stats.rejected).toBe(0);
  });

  it('destroying the event closes connections and refuses new ones', async () => {
    const d1 = await connect(a.slug, tok.d1);
    await c.post(`/api/events/${a.id}/destroy`, { confirmSlug: a.slug });
    expect([4404, 4409]).toContain((await d1.closed).code);
    await waitForState(c, a.id, ['destroyed'], 60_000);
    expect(await refused(connect(a.slug, tok.d1))).toBe(404);
  });
});
