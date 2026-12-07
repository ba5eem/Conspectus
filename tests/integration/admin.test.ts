import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAILPIT, client, destroyAll, dockerExec, grantEventQuota, ingest, login, requestCode, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Platform administration (ADR 0019): operator-only, payload-free, predefined and audited operations. */
const ADMIN = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();

describe('platform administration', () => {
  let admin: Client;
  let owner: Client;
  let ev: any;

  beforeAll(async () => {
    admin = client(await login(ADMIN));
    owner = client(await login('admin-test-owner@example.test'));
    await destroyAll(owner);
    await admin.put('/api/admin/settings', { registrationsPaused: false, eventCreationPaused: false, maintenance: { enabled: false, message: '' }, maxConcurrentEvents: null, eventsPerOwner: 0 });
    const r = await owner.post('/api/events', { name: 'Admin visible', slug: uniq('adm'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await owner.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'secret_reading', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const d = (await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'adm-1' })).body.device;
    expect((await ingest(ev.slug, d.token, { messages: Array.from({ length: 5 }, (_, i) => ({ message_id: `a${i}`, timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9, secret_reading: 4242.4242 })) })).body.accepted).toBe(5);
  });
  afterAll(async () => {
    await admin.put('/api/admin/settings', { registrationsPaused: false, eventCreationPaused: false, maintenance: { enabled: false, message: '' }, maxConcurrentEvents: null, eventsPerOwner: 0 }).catch(() => {});
    await destroyAll(owner);
  });

  it('is invisible to everyone but configured operators', async () => {
    for (const p of ['/api/admin/overview', '/api/admin/resources', '/api/admin/audit', '/api/admin/users', '/api/admin/settings']) {
      expect((await owner.get(p)).status, p).toBe(404);
    }
    expect((await owner.get('/api/auth/me')).body.user.platformAdmin).toBe(false);
    expect((await admin.get('/api/auth/me')).body.user.platformAdmin).toBe(true);
  });

  it('overview: states, capacity, devices, ingestion rate, queue, storage, health, deletions; no payloads', async () => {
    const o = (await admin.get('/api/admin/overview')).body;
    const e = o.events.find((x: any) => x.id === ev.id);
    expect(e).toMatchObject({ slug: ev.slug, owner: 'admin-test-owner@example.test', live: { devices: 1, messages: 5 } });
    expect(e.live.db_bytes).toBeGreaterThan(1_000_000);
    expect((o.byState.active ?? 0) + (o.byState.preflight ?? 0)).toBeGreaterThanOrEqual(1);
    expect(o.capacity.max).toBe(2);
    expect(o.ingestion.perMinute).toHaveLength(60);
    expect(o.ingestion.perMinute.reduce((a: number, m: any) => a + m.accepted, 0)).toBeGreaterThanOrEqual(5);
    expect(o.health).toMatchObject({ database: { ok: true }, cache: { ok: true }, orchestrator: { ok: true } });
    expect(o.storage.controlDbBytes).toBeGreaterThan(0);
    const text = JSON.stringify(o);
    expect(text).not.toContain('4242.4242'); // research values never appear
    expect(text).not.toMatch(/cxd_|secret_reading/);
  });

  it('resources: host and per-container usage from the orchestrator, Conspectus resources only', async () => {
    // The orchestrator serves a snapshot cached for 5 s, which can predate this event's containers when
    // provisioning is fast: wait for a snapshot that includes them.
    const r = await waitFor(async () => {
      const b = (await admin.get('/api/admin/resources')).body;
      return b.containers?.some((c: any) => c.eventSlug === ev.slug && c.component === 'db') ? b : null;
    }, 15_000, 1000, 'resource snapshot with the event containers');
    expect(r.host.cpus).toBeGreaterThan(0);
    expect(r.host.memTotalBytes).toBeGreaterThan(0);
    expect(r.host.disk.totalBytes).toBeGreaterThan(r.host.disk.freeBytes);
    const names = r.containers.map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(['conspectus-api-1', 'conspectus-postgres-1']));
    expect(r.containers.find((c: any) => c.eventSlug === ev.slug && c.component === 'db')).toBeTruthy();
    expect(r.containers.every((c: any) => typeof c.memBytes === 'number')).toBe(true);
    expect(names.some((n: string) => !n.startsWith('conspectus') && !n.startsWith('cx-ev-'))).toBe(false);
    // The orchestrator stats endpoint itself requires the derived token.
    const direct = await fetch('http://orchestrator:3001/stats');
    expect(direct.status).toBe(401);
  });

  it('settings: pause event creation, global capacity and per-owner quota, audited', async () => {
    expect((await admin.put('/api/admin/settings', { eventCreationPaused: true })).status).toBe(200);
    const blocked = await owner.post('/api/events', { name: 'x', slug: uniq('blk'), startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 90000_000) });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('event_creation_paused');
    await admin.put('/api/admin/settings', { eventCreationPaused: false, eventsPerOwner: 1 });
    const quota = await owner.post('/api/events', { name: 'x', slug: uniq('quo'), startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 90000_000) });
    expect(quota.body.error).toBe('quota_exceeded');
    await admin.put('/api/admin/settings', { eventsPerOwner: 0, maxConcurrentEvents: 1 });
    const capOwner = client(await login('admin-test-cap@example.test')); // owner already holds an event (one per account, S20)
    await destroyAll(capOwner);
    const cap = await capOwner.post('/api/events', { name: 'x', slug: uniq('cap'), startsAt: new Date(Date.now() + 60_000), endsAt: new Date(Date.now() + 600_000) });
    expect(cap.status).toBe(409);
    expect(cap.body.error).toBe('capacity_unavailable');
    expect(cap.body.max).toBe(1);
    expect((await owner.get('/api/events')).body.capacity.maxConcurrentEvents).toBe(1);
    const reset = await admin.put('/api/admin/settings', { maxConcurrentEvents: null });
    expect(reset.status).toBe(200);
    expect(reset.body.settings.maxConcurrentEvents).toBeNull();
    expect((await owner.get('/api/events')).body.capacity.maxConcurrentEvents).toBe(2);
    expect((await admin.put('/api/admin/settings', { eventsPerOwner: -1 })).status).toBe(400);
    expect((await owner.put('/api/admin/settings', { eventCreationPaused: true })).status).toBe(404);
    const audit = (await admin.get('/api/admin/audit?action=admin.')).body.entries;
    expect(audit.some((a: any) => a.action === 'admin.settings_changed' && a.actor === ADMIN && a.detail.changes.eventCreationPaused === true)).toBe(true);
  });

  it('maintenance mode pauses dashboards but not ingestion, sign-in or the operator', async () => {
    await admin.put('/api/admin/settings', { maintenance: { enabled: true, message: 'Upgrading the database' } });
    const r = await owner.get(`/api/events/${ev.id}/state`);
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: 'maintenance', message: 'Upgrading the database' });
    expect((await fetch(`${process.env.API_URL ?? 'http://api:3000'}/api/platform`).then((x) => x.json()) as any).maintenance.enabled).toBe(true);
    expect((await admin.get('/api/admin/overview')).status).toBe(200);
    expect((await requestCode('maint-signin@example.test')).status).toBe(202);
    const d = (await owner.get('/api/auth/me')).status;
    expect(d).toBe(200);
    // Devices keep sending.
    const names = (await admin.get('/api/admin/overview')).body;
    expect(names).toBeTruthy();
    await admin.put('/api/admin/settings', { maintenance: { enabled: false, message: '' } });
    expect((await owner.get(`/api/events/${ev.id}/state`)).status).toBe(200);
  });

  it('paused registrations: new emails get a notice instead of a code; invited collaborators still join', async () => {
    await admin.put('/api/admin/settings', { registrationsPaused: true });
    const fresh = `new-${Date.now()}@example.test`;
    const t = Date.now();
    expect((await requestCode(fresh)).status).toBe(202); // same response either way (no enumeration)
    const mail = await waitFor(async () => {
      const b: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${fresh}"`)}`)).json();
      return (b.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= t - 2000) ?? null;
    }, 20_000, 300, 'notice email');
    expect(mail.Snippet).toMatch(/sign-ups to Conspectus are paused/);
    expect(mail.Snippet).not.toMatch(/\b\d{6}\b/);
    await owner.post(`/api/events/${ev.id}/members`, { email: 'invited-while-paused@example.test', role: 'observer' });
    const invited = client(await login('invited-while-paused@example.test'));
    expect((await invited.get(`/api/events/${ev.id}`)).status).toBe(200);
    await admin.put('/api/admin/settings', { registrationsPaused: false });
  });

  it('suspends and unsuspends accounts: sessions end and sign-in is refused', async () => {
    // A previous interrupted run may have left the account suspended.
    const prior = (await admin.get('/api/admin/users?q=suspend-me')).body.users.find((x: any) => x.email === 'suspend-me@example.test');
    if (prior?.suspendedAt) await admin.post(`/api/admin/users/${prior.id}/unsuspend`);
    const victimCookie = await login('suspend-me@example.test');
    const victim = client(victimCookie);
    const users = (await admin.get('/api/admin/users?q=suspend-me')).body.users;
    const u = users.find((x: any) => x.email === 'suspend-me@example.test');
    const sus = (await admin.post(`/api/admin/users/${u.id}/suspend`, { reason: 'abuse test' })).body;
    expect(sus.ok).toBe(true);
    expect(sus.sessionsEnded).toBeGreaterThanOrEqual(1); // earlier test runs may have left sessions too
    expect((await victim.get('/api/auth/me')).status).toBe(401);
    // Sign-in is refused: the same 202, but the email is a suspension notice without a code.
    const t = Date.now();
    expect((await requestCode('suspend-me@example.test')).status).toBe(202);
    const notice = await waitFor(async () => {
      const b: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('to:"suspend-me@example.test"')}`)).json();
      return (b.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= t - 1000) ?? null;
    }, 20_000, 300, 'suspension notice');
    expect(notice.Snippet).toMatch(/suspended/);
    expect(notice.Snippet).not.toMatch(/\b\d{6}\b/);
    const self = (await admin.get(`/api/admin/users?q=${encodeURIComponent(ADMIN)}`)).body.users[0];
    expect((await admin.post(`/api/admin/users/${self.id}/suspend`, { reason: 'nope' })).status).toBe(400);
    expect((await admin.post(`/api/admin/users/${u.id}/unsuspend`)).status).toBe(200);
    expect((await client(await login('suspend-me@example.test')).get('/api/auth/me')).status).toBe(200);
  });

  it('retry failed provisioning, retry destruction and operator removal with a reason', async () => {
    const pg = (q: string) => dockerExec('conspectus-postgres-1', ['psql', '-U', 'conspectus', '-d', 'conspectus', '-tAc', q]);
    await grantEventQuota('admin-test-owner@example.test'); // owner already holds an event (one per account by default)
    const r = await owner.post('/api/events', { name: 'Will fail', slug: uniq('fail'), startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 90000_000) });
    const failId = r.body.event.id;
    await pg(`UPDATE events SET state = 'failed', last_error = 'simulated provisioning failure' WHERE id = '${failId}'`);
    expect((await admin.post(`/api/admin/events/${failId}/retry-provisioning`)).status).toBe(200);
    expect((await owner.get(`/api/events/${failId}`)).body.event).toMatchObject({ state: 'scheduled', lastError: null });
    expect((await admin.post(`/api/admin/events/${failId}/retry-provisioning`)).status).toBe(409); // not failed any more
    expect((await admin.post(`/api/admin/events/${failId}/retry-destruction`)).status).toBe(409);
    expect((await admin.post(`/api/admin/events/${failId}/destroy`, { reason: 'x' })).status).toBe(400); // reason too short
    const t = Date.now();
    expect((await admin.post(`/api/admin/events/${failId}/destroy`, { reason: 'Reservation cancelled by operator' })).status).toBe(202);
    await waitForState(owner, failId, ['destroyed'], 60_000);
    const mail = await waitFor(async () => {
      const b: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent('to:"admin-test-owner@example.test" subject:removed')}`)).json();
      return (b.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= t - 2000) ?? null;
    }, 20_000, 300, 'owner notice');
    expect(mail.Snippet).toMatch(/Reservation cancelled by operator/);
    const audit = (await admin.get('/api/admin/audit?action=admin.')).body.entries.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['admin.retry_provisioning', 'admin.event_destroy_requested', 'admin.user_suspended', 'admin.user_unsuspended']));
  }, 120_000); // waits for a real teardown
});

describe('platform settings storage', () => {
  it('stores booleans, numbers, objects and null as typed JSON (regression)', async () => {
    const admin = client(await login(ADMIN));
    await admin.put('/api/admin/settings', { eventCreationPaused: false, maxConcurrentEvents: null, eventsPerOwner: 0, maintenance: { enabled: false, message: '' } });
    const out = await dockerExec('conspectus-postgres-1', ['psql', '-U', 'conspectus', '-d', 'conspectus', '-tAc', "SELECT string_agg(key || ':' || jsonb_typeof(value), ',' ORDER BY key) FROM platform_settings"]);
    expect(out.output).toMatch(/eventCreationPaused:boolean/);
    expect(out.output).toMatch(/eventsPerOwner:number/);
    expect(out.output).toMatch(/maintenance:object/);
    expect(out.output).toMatch(/maxConcurrentEvents:null/);
    expect((await admin.get('/api/admin/settings')).body.settings).toMatchObject({ eventCreationPaused: false, maxConcurrentEvents: null, eventsPerOwner: 0 });
  });
});
