import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { verifyReceipt } from '#shared/receipt.ts';
import { API, client, destroyAll, docker, dockerExists, grantEventQuota, ingest, login, resourceNamesFor, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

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
    expect(list.body.limits).toEqual({ maxDevicesPerEvent: 100, minReportIntervalSeconds: 10, pricingUrl: expect.stringMatching(/\/pricing$/), maxPreflightDays: 7, maxLiveHours: 72, maxPostEventHours: 48, eventsPerAccount: 1 });
    const t = Date.now() + 60 * day;
    const long = await c.post('/api/events', { name: 'x', slug: uniq('long'), startsAt: iso(t), endsAt: iso(t + 3 * day + 60_000) });
    expect(long.status).toBe(400);
    expect(long.body).toMatchObject({ error: 'beta_limit', limit: 'live_duration' });
    const many = await c.post('/api/events', { name: 'x', slug: uniq('many'), startsAt: iso(t), endsAt: iso(t + day), expectedDevices: 101 });
    expect(many.body).toMatchObject({ error: 'beta_limit', limit: 'devices', max: 100 });
    const ok = await c.post('/api/events', { name: 'x', slug: uniq('ok3d'), startsAt: iso(t), endsAt: iso(t + 3 * day), expectedDevices: 100, expectedIntervalSeconds: 10 });
    expect(ok.status).toBe(201);
    expect(ok.body.event.expectedIntervalSeconds).toBe(10);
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
    await useInternalTier(ev.id); // dense test data (ADR 0034)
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
    await useInternalTier(ev.id); // dense test data (ADR 0034)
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

describe('free tier: one reading per device every 10 s, by measurement time (S27 follow-up, ADR 0034)', () => {
  let c: Client;
  let ev: any;
  let token: string;
  const msg = (id: string, ms: number) => ({ message_id: id, timestamp: iso(ms), lat: 10.3, lon: 123.9, temp: 20 });
  beforeAll(async () => {
    c = client(await login('beta-interval@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Interval', slug: uniq('bi'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 7200 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    expect(ev).toMatchObject({ tier: 'free', minReportIntervalSeconds: 10 });
    expect((await c.put(`/api/events/${ev.id}/schema`, SCHEMA)).status).toBe(200);
    token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'slow-1' })).body.device.token;
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('refuses readings closer than 9 s to another reading of the same device, in a batch and across requests', async () => {
    const t0 = Date.now() - 600_000;
    // 1 s apart: readings at least 9 s apart survive (10 s minimum with 10% jitter tolerance): t0, +9 s, +18 s.
    const dense = Array.from({ length: 20 }, (_, i) => msg(`d${i}`, t0 + i * 1000));
    const r = await ingest(ev.slug, token, { messages: dense });
    expect(r.status).toBe(200);
    expect(r.body.accepted).toBe(3);
    expect(r.body.results.filter((x: any) => x.status === 'accepted').map((x: any) => x.message_id)).toEqual(['d0', 'd9', 'd18']);
    const refused = r.body.results.filter((x: any) => x.status === 'rejected');
    expect(refused).toHaveLength(17);
    expect(refused[0]).toMatchObject({ code: 'reporting_interval' });
    expect(refused[0].errors[0]).toMatch(/every 10 s.*\/pricing/);
    // Across requests: 5 s after the last stored reading (t0 + 18 s) is refused, 9.5 s later is accepted.
    expect((await ingest(ev.slug, token, { messages: [msg('x1', t0 + 23_000)] })).body.accepted).toBe(0);
    expect((await ingest(ev.slug, token, { messages: [msg('x2', t0 + 27_500)] })).body.accepted).toBe(1);
    // A retry of a stored reading is still a duplicate, not a refusal.
    const again = await ingest(ev.slug, token, { messages: [msg('d0', t0)] });
    expect(again.body).toMatchObject({ accepted: 0, duplicates: 1, rejected: 0 });
  });

  it('accepts buffered and batch uploads of properly spaced readings at any upload speed', async () => {
    // 45 minutes offline at one reading per 10 s, uploaded at once in batches (as the SDKs do). The per-device
    // arrival cap (300 per 10 s) still applies to uploads; larger backlogs drain over several windows.
    const t0 = Date.now() - 3600_000 - 120_000;
    const buffered = Array.from({ length: 270 }, (_, i) => msg(`b${i}`, t0 + i * 10_000));
    let accepted = 0;
    for (let k = 0; k < buffered.length; k += 135) {
      const r = await ingest(ev.slug, token, { messages: buffered.slice(k, k + 135) });
      expect(r.status).toBe(200);
      accepted += r.body.accepted;
    }
    expect(accepted).toBe(270);
  });

  it('refuses configured intervals below 10 s with a pricing link; an operator can move an event to the internal tier', async () => {
    const t = Date.now() + 40 * day;
    const fast = await c.post('/api/events', { name: 'fast', slug: uniq('fast'), startsAt: iso(t), endsAt: iso(t + day), expectedIntervalSeconds: 5 });
    expect(fast.status).toBe(400);
    expect(fast.body).toMatchObject({ error: 'tier_limit', minIntervalSeconds: 10, pricingUrl: expect.stringMatching(/\/pricing$/) });
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'fast-1', expectedIntervalSeconds: 2 })).body.error).toBe('tier_limit');
    expect((await c.post(`/api/events/${ev.id}/simulations`, { scenario: 'stationary', deviceCount: 2, intervalSeconds: 1 })).body.error).toBe('tier_limit');
    const csv = await c.post(`/api/events/${ev.id}/devices/csv`, 'device_id,expected_interval_seconds\nok-1,30\nfast-2,1');
    expect(csv.body.created.map((d: any) => d.deviceId)).toEqual(['ok-1']);
    expect(csv.body.errors[0].error).toMatch(/every 10 s/);
    // Owners can't change their own tier; operators can (paid tiers are not assignable: coming soon).
    expect((await c.put(`/api/admin/events/${ev.id}/tier`, { tier: 'internal' })).status).toBe(404);
    await useInternalTier(ev.id);
    expect((await c.get(`/api/events/${ev.id}`)).body.event).toMatchObject({ tier: 'internal', minReportIntervalSeconds: 0 });
    const t1 = Date.now() - 30_000;
    expect((await ingest(ev.slug, token, { messages: [msg('i1', t1), msg('i2', t1 + 1000)] })).body.accepted).toBe(2);
  });
});
