import { describe, expect, it } from 'vitest';
import { API, client, readCode, requestCode, uniq } from '../helpers.ts';

const post = (path: string, body: unknown) =>
  fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('passwordless email-code sign-in (Mailpit)', () => {
  it('full flow: request, wrong code, right code, session, single use, logout', async () => {
    const email = `${uniq('auth')}@example.test`;
    const t = Date.now();
    expect((await requestCode(email)).status).toBe(202);
    const code = await readCode(email, t);
    expect(code).toMatch(/^\d{6}$/);

    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    expect((await post('/api/auth/verify', { email, code: wrong })).status).toBe(401);

    const ok = await post('/api/auth/verify', { email, code });
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/cx_session=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    const cookie = setCookie.split(';')[0];

    const me = await client(cookie).get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);

    // Single use.
    expect((await post('/api/auth/verify', { email, code })).status).toBe(401);

    expect((await client(cookie).post('/api/auth/logout')).status).toBe(200);
    expect((await client(cookie).get('/api/auth/me')).status).toBe(401);
  });

  it('locks a code after 5 wrong attempts', async () => {
    const email = `${uniq('lock')}@example.test`;
    const t = Date.now();
    await requestCode(email);
    const code = await readCode(email, t);
    const wrong = String((Number(code) + 7) % 1_000_000).padStart(6, '0');
    for (let i = 0; i < 5; i++) expect((await post('/api/auth/verify', { email, code: wrong })).status).toBe(401);
    expect((await post('/api/auth/verify', { email, code })).status).toBe(429);
  });

  it('rate-limits code requests per email', async () => {
    const email = `${uniq('rl')}@example.test`;
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await requestCode(email)).status);
    expect(statuses.slice(0, 5)).toEqual([202, 202, 202, 202, 202]);
    expect(statuses[5]).toBe(429);
  });

  it('rejects malformed input and unauthenticated access', async () => {
    expect((await post('/api/auth/request-code', { email: 'not-an-email' })).status).toBe(400);
    expect((await post('/api/auth/verify', { email: 'a@b.test', code: 'abc' })).status).toBe(400);
    expect((await fetch(`${API}/api/events`)).status).toBe(401);
    expect((await fetch(`${API}/api/auth/me`, { headers: { cookie: 'cx_session=forged' } })).status).toBe(401);
  });
});
