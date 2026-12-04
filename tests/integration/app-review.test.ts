import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, MAILPIT, client, login, requestCode, waitFor, type Client } from '../helpers.ts';

/**
 * App Store review access (I4, ADR 0040): one configured address signs in with a fixed code (no email), only while an
 * administrator has it switched on, and watches a private review event where it can share its location.
 * The development stack configures app-review@example.test with code 424242 (compose.yaml).
 */
const ADMIN = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
const REVIEW = 'app-review@example.test';
const CODE = '424242';
const verify = (code: string, clientKind: 'web' | 'app' = 'web') =>
  fetch(`${API}/api/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: REVIEW, code, client: clientKind }) });
const mailsTo = async (email: string) => ((await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()) as any).messages?.length ?? 0;

describe('App Store review access', () => {
  let admin: Client;
  beforeAll(async () => { admin = client(await login(ADMIN)); });
  afterAll(async () => {
    await admin.put('/api/admin/settings', { appReview: false });
    await waitFor(async () => (await admin.get('/api/admin/overview')).body.events.filter((e: any) => e.slug.startsWith('review-') && e.state !== 'destroyed').length === 0 ? true : null,
      120_000, 2000, 'review event destroyed');
  }, 150_000);

  it('is off by default: the fixed code does not work', async () => {
    await admin.put('/api/admin/settings', { appReview: false });
    expect((await admin.get('/api/admin/overview')).body.appReviewEmail).toBe(REVIEW);
    expect((await verify(CODE)).status).toBe(401);
  });

  it('when switched on, signs in with the fixed code without sending email, and refuses wrong codes', async () => {
    expect((await admin.put('/api/admin/settings', { appReview: true })).status).toBe(200);
    const before = await mailsTo(REVIEW);
    expect((await requestCode(REVIEW)).status).toBe(202);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await mailsTo(REVIEW)).toBe(before);
    expect((await verify('000000')).status).toBe(401);
    const app = await verify(CODE, 'app');
    expect(app.status).toBe(200);
    const body: any = await app.json();
    expect(body).toMatchObject({ user: { email: REVIEW }, expiresInDays: 30 });
    expect(body.token).toEqual(expect.any(String));
    const audit = await admin.get('/api/admin/audit?action=auth.app_review');
    expect(JSON.stringify(audit.body)).toContain('auth.app_review_sign_in');
  });

  it('gives the reviewer a private, live review event where they can share their location', async () => {
    const v = await verify(CODE);
    const reviewer = client(v.headers.get('set-cookie')!.split(';')[0]);
    const ev = await waitFor(async () => {
      const list = (await reviewer.get('/api/events')).body.events ?? [];
      return list.find((e: any) => e.name === 'App Review' && ['preflight', 'active'].includes(e.state)) ?? null;
    }, 170_000, 2000, 'live review event');
    expect(ev.role).toBe('observer');
    expect(ev.visibility).toBe('private');
    // Simulated drones are reporting.
    await waitFor(async () => ((await reviewer.get(`/api/events/${ev.id}/state`)).body.devices ?? []).filter((d: any) => d.position).length >= 5 ? true : null, 60_000, 2000, 'review drones');
    // Not part of the public demo, and not a public event page.
    expect(((await (await fetch(`${API}/api/demo`)).json()) as any).scenarios.map((s: any) => s.id)).not.toContain('app-review');
    expect((await fetch(`${API}/api/public/events/${ev.slug}`)).status).not.toBe(200);
    // Location sharing works as for any invited guest.
    expect((await reviewer.get(`/api/events/${ev.id}/location-sharing`)).body).toMatchObject({ available: true, sharing: false });
    expect((await reviewer.put(`/api/events/${ev.id}/location-sharing`, { name: 'Reviewer' })).status).toBe(200);
    const up = await reviewer.post(`/api/events/${ev.id}/locations`, { points: [{ id: 'r-1', t: new Date().toISOString(), lat: 37.3349, lon: -122.009, accuracy: 12 }] });
    expect(up.body).toMatchObject({ accepted: 1, rejected: 0 });
    expect((await reviewer.del(`/api/events/${ev.id}/location-sharing`)).body).toEqual({ sharing: false });
    // Read-only otherwise.
    expect((await reviewer.post(`/api/events/${ev.id}/devices`, { deviceId: 'x-1' })).status).toBe(403);
  }, 240_000);

  it('switching it off stops the fixed code at once', async () => {
    await admin.put('/api/admin/settings', { appReview: false });
    expect((await verify(CODE)).status).toBe(401);
  });
});
