import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { API, MAILPIT, client, login, waitFor, type Client } from '../helpers.ts';

/** Public status page and beta feedback (ADR 0020). */
const ADMIN = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
const getJson = async (path: string) => { const r = await fetch(`${API}${path}`); return { status: r.status, headers: r.headers, body: (await r.json()) as any }; };

describe('status page', () => {
  let admin: Client;
  beforeAll(async () => { admin = client(await login(ADMIN)); });
  afterAll(async () => { await admin.put('/api/admin/settings', { statusNotice: null, maintenance: { enabled: false, message: '' } }); });

  it('reports each service from recorded samples, without infrastructure details', async () => {
    const s = await waitFor(async () => {
      const r = (await getJson('/api/status')).body;
      // Also waits out the 15 s public cache (an earlier run may have left a notice cached).
      return r.overall === 'operational' && r.components.every((c: any) => c.status !== 'unknown') ? r : null;
    }, 90_000, 2000, 'first status samples');
    expect(s.overall).toBe('operational');
    expect(s.components.map((c: any) => c.id)).toEqual(['dashboard', 'ingestion', 'mqtt', 'provisioning', 'email']);
    for (const c of s.components) {
      expect(c.status).toBe('operational');
      expect(c.history).toHaveLength(24);
      expect(c.uptime24h).toBeGreaterThan(0);
    }
    const text = JSON.stringify(s);
    // Timestamps are removed first: "…:10.956Z" looked like a 10.x address whenever the clock read 10 seconds.
    expect(text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '')).not.toMatch(/api:|orchestrator:|postgres|redis|mailpit|172\.|10\.\d|version|\d+\.\d+\.\d+/i);
  }, 120_000);

  it('shows operator notices and maintenance, publicly and without login', async () => {
    expect((await admin.put('/api/admin/settings', { statusNotice: { level: 'degraded', message: 'Map tiles are slow to load' } })).status).toBe(200);
    expect((await admin.put('/api/admin/settings', { statusNotice: { level: 'nope', message: 'x' } })).status).toBe(400);
    await new Promise((r) => setTimeout(r, 16_500)); // public cache
    let s = (await getJson('/api/status')).body;
    expect(s).toMatchObject({ overall: 'degraded', notice: { level: 'degraded', message: 'Map tiles are slow to load' } });
    expect((await admin.put('/api/admin/settings', { statusNotice: null, maintenance: { enabled: true, message: 'Upgrading' } })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 16_500));
    s = (await getJson('/api/status')).body;
    expect(s.overall).toBe('maintenance');
    expect(s.components.find((c: any) => c.id === 'dashboard').status).toBe('maintenance');
    expect(s.maintenance.message).toBe('Upgrading');
    await admin.put('/api/admin/settings', { maintenance: { enabled: false, message: '' } });
  }, 60_000);
});

describe('feedback', () => {
  let user: Client;
  let admin: Client;
  beforeAll(async () => {
    user = client(await login('feedback-user@example.test'));
    admin = client(await login(ADMIN));
    // Repeated local runs would hit the 10-per-hour limit for this test account.
    const me = (await user.get('/api/auth/me')).body.user;
    const r = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
    await r.del(`rl:feedback:${me.id}`);
    r.disconnect();
  });

  it('signed-in users send bugs, feature requests and usability notes; diagnostics only as allowed fields', async () => {
    expect((await client('').post('/api/feedback', { kind: 'bug', message: 'x y z' })).status).toBe(401);
    const t = Date.now();
    const bug = await user.post('/api/feedback', { kind: 'bug', message: 'The map stays grey after sign-in', page: '/app/events/abc?token=secret#x',
      diagnostics: { userAgent: 'Test/1.0', viewport: '1400x900', path: '/app/events/abc?x=1', time: new Date().toISOString(), recentErrors: ['TypeError: x is undefined'] } });
    expect(bug.status).toBe(201);
    expect((await user.post('/api/feedback', { kind: 'feature', message: 'Export to KML please' })).status).toBe(201);
    expect((await user.post('/api/feedback', { kind: 'usability', message: 'Hard to find the schema tab' })).status).toBe(201);
    // Anything outside the fixed diagnostic fields is refused (no research data can ride along).
    expect((await user.post('/api/feedback', { kind: 'bug', message: 'with data', diagnostics: { telemetry: [{ lat: 1 }] } })).status).toBe(400);
    expect((await user.post('/api/feedback', { kind: 'praise', message: 'nice' })).status).toBe(400);
    expect((await user.post('/api/feedback', { kind: 'bug', message: 'x' })).status).toBe(400);
    // Operators are told about bug reports.
    const mail = await waitFor(async () => {
      const b: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${ADMIN}" subject:"bug report"`)}`)).json();
      return (b.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= t - 2000) ?? null;
    }, 20_000, 300, 'operator email');
    expect(mail.Snippet).toMatch(/map stays grey/);

    const list = (await admin.get('/api/admin/feedback')).body;
    const f = list.feedback.find((x: any) => x.id === bug.body.id);
    expect(f).toMatchObject({ kind: 'bug', email: 'feedback-user@example.test', status: 'new', page: '/app/events/abc' });
    expect(f.diagnostics).toMatchObject({ userAgent: 'Test/1.0', path: '/app/events/abc', recentErrors: ['TypeError: x is undefined'] });
    expect(list.counts.new).toBeGreaterThanOrEqual(3);
    expect(list.feedback.find((x: any) => x.message === 'Export to KML please').diagnostics).toBeNull();
  });

  it('operators categorize and resolve feedback; users cannot; changes are audited', async () => {
    const list = (await admin.get('/api/admin/feedback?kind=feature')).body.feedback;
    const id = list[0].id;
    expect((await user.patch(`/api/admin/feedback/${id}`, { status: 'resolved' })).status).toBe(404);
    expect((await user.get('/api/admin/feedback')).status).toBe(404);
    const r = await admin.patch(`/api/admin/feedback/${id}`, { status: 'planned', category: 'exports', note: 'Next quarter' });
    expect(r.body).toMatchObject({ status: 'planned', category: 'exports' });
    await admin.patch(`/api/admin/feedback/${id}`, { status: 'resolved' });
    const after = (await admin.get('/api/admin/feedback?status=resolved')).body.feedback.find((x: any) => x.id === id);
    expect(after).toMatchObject({ status: 'resolved', category: 'exports', operatorNote: 'Next quarter' });
    expect(after.resolvedAt).toBeTruthy();
    expect((await admin.patch(`/api/admin/feedback/${id}`, { status: 'closed' })).status).toBe(400);
    const audit = (await admin.get('/api/admin/audit?action=admin.feedback')).body.entries;
    expect(audit.some((a: any) => a.detail.id === id && a.detail.status === 'planned')).toBe(true);
    expect((await admin.get('/api/admin/overview')).body.feedback.new).toBeGreaterThanOrEqual(1);
  });
});
