import { describe, expect, it } from 'vitest';
import { API, client, destroyAll, login, readCode, requestCode, uniq, waitForState } from '../helpers.ts';

/**
 * iPhone app sessions and account deletion (I1, ADR 0040). The app signs in with the same email code as the
 * website but receives a bearer token instead of a cookie; anyone can delete their own account.
 */
async function appLogin(email: string): Promise<{ status: number; body: any; setCookie: string | null }> {
  const t = Date.now();
  expect((await requestCode(email)).status).toBe(202);
  const code = await readCode(email, t);
  const r = await fetch(`${API}/api/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code, client: 'app' }) });
  return { status: r.status, body: (await r.json()) as any, setCookie: r.headers.get('set-cookie') };
}

const bearer = (token: string) => ({
  get: async (p: string) => { const r = await fetch(`${API}${p}`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, body: (await r.json()) as any }; },
  post: async (p: string, b: unknown = {}) => {
    const r = await fetch(`${API}${p}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: r.status, body: (await r.json()) as any };
  },
});

describe('app sessions', () => {
  it('signs in with the email code and returns a bearer token instead of a cookie', async () => {
    const email = `${uniq('app')}@example.test`;
    const r = await appLogin(email);
    expect(r.status).toBe(200);
    expect(r.setCookie).toBeNull();
    expect(r.body).toMatchObject({ user: { email }, expiresInDays: 30 });
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    const app = bearer(r.body.token);
    expect((await app.get('/api/auth/me')).body.user.email).toBe(email);
    expect((await app.get('/api/events')).status).toBe(200);
  });

  it('rejects unknown tokens and signs out the token it was given', async () => {
    expect((await bearer('x'.repeat(43)).get('/api/auth/me')).status).toBe(401);
    expect((await fetch(`${API}/api/auth/me`, { headers: { authorization: 'Basic abc' } })).status).toBe(401);
    const r = await appLogin(`${uniq('app-out')}@example.test`);
    const app = bearer(r.body.token);
    expect((await app.post('/api/auth/logout')).status).toBe(200);
    expect((await app.get('/api/auth/me')).status).toBe(401);
  });

  it('keeps browser sign-in on a cookie', async () => {
    const cookie = await login(`${uniq('web')}@example.test`);
    expect(cookie).toMatch(/^cx_session=/);
  });
});

describe('account deletion', () => {
  it('requires the email to be retyped', async () => {
    const email = `${uniq('del-confirm')}@example.test`;
    const c = client(await login(email));
    const r = await c.post('/api/account/delete', { email: 'someone-else@example.test' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('confirmation_mismatch');
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });

  it('deletes a guest account outright and removes their invitations', async () => {
    const owner = client(await login(`${uniq('del-owner')}@example.test`));
    const ev = (await owner.post('/api/events', { name: 'Guest deletion', slug: uniq('gdel'), startsAt: new Date(Date.now() + 2 * 86400_000), endsAt: new Date(Date.now() + 2 * 86400_000 + 3600_000) })).body.event;
    const guestEmail = `${uniq('del-guest')}@example.test`;
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: guestEmail, role: 'observer' })).status).toBe(201);
    const r = await appLogin(guestEmail);
    const guest = bearer(r.body.token);
    const firstId = r.body.user.id;
    expect((await guest.get(`/api/events/${ev.id}`)).status).toBe(200);

    const d = await guest.post('/api/account/delete', { email: guestEmail.toUpperCase() });
    expect(d.status).toBe(200);
    expect(d.body.mode).toBe('deleted');
    expect((await guest.get('/api/auth/me')).status).toBe(401);
    expect((await owner.get(`/api/events/${ev.id}/members`)).body.members.map((m: any) => m.email)).not.toContain(guestEmail);
    // The owner's audit log keeps the invitation but no longer names the deleted guest.
    const audit = JSON.stringify((await owner.get(`/api/events/${ev.id}/audit`)).body);
    expect(audit).toContain('member.invited');
    expect(audit).not.toContain(guestEmail);
    // Signing in again creates a new, empty account.
    const again = await appLogin(guestEmail);
    expect(again.body.user.id).not.toBe(firstId);
    expect((await bearer(again.body.token).get(`/api/events/${ev.id}`)).status).toBe(404);
    await destroyAll(owner);
  });

  it('refuses while the owner has open events, then anonymizes an owner with event history', async () => {
    const email = `${uniq('del-ev')}@example.test`;
    const c = client(await login(email));
    const ev = (await c.post('/api/events', { name: 'Open event', slug: uniq('odel'), startsAt: new Date(Date.now() + 2 * 86400_000), endsAt: new Date(Date.now() + 2 * 86400_000 + 3600_000) })).body.event;
    const refused = await c.post('/api/account/delete', { email });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('owns_open_events');
    expect(refused.body.events).toEqual([{ id: ev.id, name: 'Open event' }]);

    await destroyAll(c);
    await waitForState(c, ev.id, ['destroyed']);
    const d = await c.post('/api/account/delete', { email });
    expect(d.status).toBe(200);
    expect(d.body.mode).toBe('anonymized');
    expect((await c.get('/api/auth/me')).status).toBe(401);
    // The address is free again: signing in makes a fresh account with no events.
    const fresh = client(await login(email));
    expect((await fresh.get('/api/events')).body.events).toEqual([]);
  });
});
