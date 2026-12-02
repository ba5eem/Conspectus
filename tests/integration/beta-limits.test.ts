import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { verifyReceipt } from '#shared/receipt.ts';
import { API, client, destroyAll, docker, dockerExists, grantEventQuota, ingest, login, resourceNamesFor, uniq, waitFor, waitForState, type Client } from '../helpers.ts';

/** S20: free-beta limits (SPEC §4), ingestion rate limits, preflight clearing, signed receipts, crash recovery. */
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const SCHEMA = { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } };

describe('free-beta limits are enforced by the server', () => {
  let c: Client;
  // Reset the quota first: an aborted earlier run may have left it raised.
  beforeAll(async () => { c = client(await login('beta-limits@example.test')); await grantEventQuota('beta-limits@example.test', null); await destroyAll(c); });
  afterAll(async () => { await destroyAll(c); });

  it('publishes the limits and rejects live windows over 3 days and more than 100 devices', async () => {
    const list = await c.get('/api/events');
    expect(list.body.limits).toEqual({ maxDevicesPerEvent: 100, maxPreflightDays: 7, maxLiveHours: 72, maxPostEventHours: 48, eventsPerAccount: 1 });
    const t = Date.now() + 60 * day;
    const long = await c.post('/api/events', { name: 'x', slug: uniq('long'), startsAt: iso(t), endsAt: iso(t + 3 * day + 60_000) });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ error: 'beta_limit', limit: 'live_duration' });
    const many = await c.post('/api/events', { name: 'x', slug: uniq('many'), startsAt: iso(t), endsAt: iso(t + day), expectedDevices: 101 });
    expect(many.body).toMatchObject({ error: 'beta_limit', limit: 'devices', max: 100 });
    const ok = await c.post('/api/events', { name: 'x', slug: uniq('ok3d'), startsAt: iso(t), endsAt: iso(t + 3 * day), expectedDevices: 100, expectedIntervalSeconds: 5 });
    expect(ok.status).toBe(201);
    expect(ok.body.event.expectedIntervalSeconds).toBe(5);
  });

  it('allows one provisioned event per account at a time, but later non-overlapping reservations', async () => {
    const t = Date.now() + 60 * day; // overlaps the event from the previous test
    const overlap = await c.post('/api/events', { name: 'x', slug: uniq('ovl'), startsAt: iso(t + day), endsAt: iso(t + 2 * day), preflightDays: 0 });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toMatchObject({ error: 'beta_limit', limit: 'events_per_account' });
    const later = await c.post('/api/events', { name: 'x', slug: uniq('later'), startsAt: iso(t + 20 * day), endsAt: iso(t + 21 * day), preflightDays: 1 });
    expect(later.status).toBe(201);
    // The operator can raise one account's quota (SPEC §21); then an overlapping event is admitted.
    await grantEventQuota('beta-limits@example.test', 2);
    const allowed = await c.post('/api/events', { name: 'x', slug: uniq('ovl2'), startsAt: iso(t + day), endsAt: iso(t + 2 * day), preflightDays: 0 });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(201);
    await grantEventQuota('beta-limits@example.test', null);
    // Another account is unaffected by this account's limit.
    const other = client(await login('beta-limits-other@example.test'));
    await destroyAll(other);
    const r = await other.post('/api/events', { name: 'x', slug: uniq('oth'), startsAt: iso(t + 25 * day), endsAt: iso(t + 26 * day) }); // within the 90-day horizon
    expect(r.status).toBe(201);
    await destroyAll(other);
  });
});

describe('live event: device cap, rate limits, preflight clearing, signed receipt', () => {
  let c: Client;
  let ev: any;
  let token: string;
  beforeAll(async () => {
    c = client(await login('beta-live@example.test'));
    await destroyAll(c);
    // Starts 60 s from now: preflight first (test data), then active (research data).
    const r = await c.post('/api/events', { name: 'Beta live', slug: uniq('bl'), startsAt: new Date(Date.now() + 60_000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    expect(r.status).toBe(201);
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    expect((await c.put(`/api/events/${ev.id}/schema`, SCHEMA)).status).toBe(200);
    const d = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'probe-1' });
    token = d.body.device.token;
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('caps active devices at 100 (CSV and manual); revoking frees a slot', async () => {
    const big = ['device_id', ...Array.from({ length: 100 }, (_, i) => `bulk-${i}`)].join('\n'); // 1 existing + 100 = 101
    const tooMany = await c.post(`/api/events/${ev.id}/devices/csv`, big);
    expect(tooMany.status).toBe(409);
    expect(tooMany.body).toMatchObject({ error: 'beta_limit', max: 100 });
    const fits = ['device_id', ...Array.from({ length: 99 }, (_, i) => `bulk-${i}`)].join('\n');
    expect((await c.post(`/api/events/${ev.id}/devices/csv`, fits)).body.created).toHaveLength(99);
    const extra = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'one-too-many' });
    expect(extra.status).toBe(409);
    expect(extra.body.error).toBe('beta_limit');
    expect((await c.post(`/api/events/${ev.id}/devices/bulk-0/revoke`)).status).toBe(200);
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'replacement' })).status).toBe(201);
  });

  it('rate-limits a device per 10 s window over REST (429 + Retry-After, nothing stored) and WebSocket (error frame)', async () => {
    const batch = (n: number, p: string) => Array.from({ length: n }, (_, i) => ({ message_id: `${p}-${i}`, timestamp: new Date().toISOString(), temp: i }));
    // Align to the start of a window so both requests fall into it.
    await new Promise((r) => setTimeout(r, 10_000 - (Date.now() % 10_000) + 50));
    expect((await ingest(ev.slug, token, batch(300, 'rl-a'))).body.accepted).toBe(300);
    const res = await fetch(`${API}/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(batch(5, 'rl-b')) });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'rate_limited', scope: 'device', limitPer10s: 300 });

    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/v1/ingest/${ev.slug}/ws`, { headers: { authorization: `Bearer ${token}` } });
    const frames: any[] = [];
    ws.on('message', (m) => frames.push(JSON.parse(m.toString())));
    await waitFor(async () => frames.find((f) => f.type === 'ready'), 10_000);
    ws.send(JSON.stringify({ type: 'telemetry', ref: 'r1', messages: batch(2, 'rl-ws') }));
    const err = await waitFor(async () => frames.find((f) => f.ref === 'r1'), 10_000);
    expect(err).toMatchObject({ type: 'error', code: 'rate_limited' });
    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.close();
    // After the window, the refused messages are accepted (they were never stored).
    await new Promise((r) => setTimeout(r, (err.retry_after_s ?? 10) * 1000 + 200));
    expect((await ingest(ev.slug, token, batch(5, 'rl-b'))).body.accepted).toBe(5);
  }, 60_000);

  it('clears preflight test data only; research data measured after the start is untouched', async () => {
    await ingest(ev.slug, token, [{ message_id: 'pf-1', timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9, temp: 1 }]);
    const live = await waitForState(c, ev.id, ['active'], 90_000);
    await ingest(ev.slug, token, [{ message_id: 'research-1', timestamp: new Date().toISOString(), lat: 10.31, lon: 123.91, temp: 2 },
      { message_id: 'research-2', timestamp: new Date(Date.now() + 1000).toISOString(), lat: 10.32, lon: 123.92, temp: 3 }]);
    const all = async () => (await c.get(`/api/events/${live.id}/telemetry?limit=1000`)).body;
    const before = await all();
    const researchBefore = (before.messages ?? before.telemetry ?? before).filter((m: any) => String(m.messageId ?? m.message_id).startsWith('research-'));
    expect(researchBefore).toHaveLength(2);
    expect((await c.post(`/api/events/${ev.id}/preflight/clear`, {})).status).toBe(400); // explicit confirmation required
    const cleared = await c.post(`/api/events/${ev.id}/preflight/clear`, { confirm: 'clear-test-data' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.cleared.telemetry).toBeGreaterThanOrEqual(306); // rate-limit batches + pf-1, all measured in preflight
    const after = await all();
    const rows = after.messages ?? after.telemetry ?? after;
    expect(rows.filter((m: any) => String(m.messageId ?? m.message_id).startsWith('research-'))).toHaveLength(2);
    expect(rows.some((m: any) => (m.messageId ?? m.message_id) === 'pf-1')).toBe(false);
    const audit = (await c.get(`/api/events/${ev.id}/audit`)).body;
    expect(JSON.stringify(audit)).toContain('event.preflight_cleared');
  }, 90_000);

  it('issues a signed deletion receipt that verifies with the published key and fails when altered', async () => {
    expect((await c.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })).status).toBe(202);
    const done = await waitForState(c, ev.id, ['destroyed'], 120_000);
    const { issuedAt, ...receipt } = done.deletionReceipt;
    expect(receipt.signature.alg).toBe('Ed25519');
    const key: any = await (await fetch(`${API}/api/receipts/public-key`)).json();
    expect(key.keyId).toBe(receipt.signature.keyId);
    expect(verifyReceipt(receipt, key.publicKeyPem)).toBe(true); // offline, with only the public key
    const tampered = { ...receipt, trigger: 'automatic_expiry' === receipt.trigger ? 'owner_request' : 'automatic_expiry' };
    expect(verifyReceipt(tampered, key.publicKeyPem)).toBe(false);
    const v: any = await (await fetch(`${API}/api/receipts/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(receipt) })).json();
    expect(v.valid).toBe(true);
  }, 150_000);
});

describe('crash recovery and stale work after destruction', () => {
  const ORCH = 'conspectus-orchestrator-1';
  let c: Client;
  beforeAll(async () => { c = client(await login('beta-recovery@example.test')); await destroyAll(c); });
  afterAll(async () => { await destroyAll(c); });

  const orchestratorHealthy = () => waitFor(async () => (await docker.getContainer(ORCH).inspect()).State.Health?.Status === 'healthy', 60_000, 500, 'orchestrator healthy');

  it('finishes provisioning after the orchestrator is killed mid-provisioning', async () => {
    const r = await c.post('/api/events', { name: 'Recover', slug: uniq('rp'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    await waitForState(c, r.body.event.id, ['provisioning', 'preflight', 'active'], 30_000);
    // Kill as soon as the event's first container exists (or immediately if it's too quick to catch).
    await waitFor(async () => (await docker.listContainers({ all: true, filters: { label: [`io.conspectus.event=${r.body.event.id}`] } })).length > 0, 30_000, 100).catch(() => null);
    await docker.getContainer(ORCH).restart({ t: 0 });
    await orchestratorHealthy();
    const ev = await waitForState(c, r.body.event.id, ['preflight', 'active'], 120_000);
    const names = await resourceNamesFor(ev.id);
    expect(await dockerExists('container', names.db)).toBe(true);
    expect(await dockerExists('container', names.worker)).toBe(true);
    // Exactly one DB and one worker container: the retry reused or replaced the partial stack.
    const list = await docker.listContainers({ all: true, filters: { label: [`io.conspectus.event=${ev.id}`] } });
    expect(list.length).toBe(2);
  }, 200_000);

  it('finishes destruction after the orchestrator is killed mid-destruction; nothing comes back', async () => {
    const { body } = await c.get('/api/events');
    const ev = body.events.find((e: any) => ['preflight', 'active'].includes(e.state));
    const names = await resourceNamesFor(ev.id);
    expect((await c.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })).status).toBe(202);
    await waitForState(c, ev.id, ['destroying', 'destroyed'], 30_000);
    await docker.getContainer(ORCH).restart({ t: 0 });
    await orchestratorHealthy();
    const done = await waitForState(c, ev.id, ['destroyed'], 120_000);
    expect(done.deletionReceipt.signature).toBeTruthy();
    for (const [kind, name] of [['container', names.db], ['container', names.worker], ['network', names.network], ['volume', names.volume]] as const) {
      expect(await dockerExists(kind, name)).toBe(false);
    }
    // Delayed telemetry and a further orchestrator restart cannot recreate the environment.
    const late = await ingest(ev.slug, 'cxd_whatever', { message_id: 'late', timestamp: new Date().toISOString() });
    expect([404, 409]).toContain(late.status);
    await docker.getContainer(ORCH).restart({ t: 0 });
    await orchestratorHealthy();
    await new Promise((r) => setTimeout(r, 5000));
    expect((await docker.listContainers({ all: true, filters: { label: [`io.conspectus.event=${ev.id}`] } })).length).toBe(0);
    expect((await c.get(`/api/events/${ev.id}`)).body.event.state).toBe('destroyed');
  }, 200_000);
});
