import { beforeAll, describe, expect, it } from 'vitest';
import { client, destroyAll, login, uniq, waitForState, type Client } from '../helpers.ts';

const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('event scheduling and admission control', () => {
  let c: Client;
  beforeAll(async () => {
    c = client(await login('scheduler@example.test'));
    await destroyAll(c);
  });

  it('validates slugs and schedules', async () => {
    const t = Date.now() + 30 * day;
    const mk = (slug: string, extra: object = {}) => c.post('/api/events', { name: 'X', slug, startsAt: iso(t), endsAt: iso(t + day), ...extra });
    expect((await mk('api')).body.error).toBe('invalid_slug');
    expect((await mk('Bad_Slug')).body.error).toBe('invalid_slug');
    expect((await mk(uniq('ok'), { endsAt: iso(t - day) })).body.error).toBe('invalid_schedule');
    expect((await mk(uniq('ok'), { startsAt: iso(Date.now() - day), endsAt: iso(Date.now()) })).body.error).toBe('invalid_schedule');
    expect((await mk(uniq('ok'), { preflightDays: 8 })).status).toBe(400);
    expect((await mk(uniq('ok'), { timezone: 'Mars/Olympus' })).status).toBe(400);
  });

  it('admits at most MAX_CONCURRENT_EVENTS (2) overlapping events', async () => {
    const t = Date.now() + 40 * day;
    const body = (slug: string, start: number) => ({ name: slug, slug, timezone: 'Asia/Manila', startsAt: iso(start), endsAt: iso(start + 2 * day), preflightDays: 1 });
    // Overlapping events come from different accounts: one account may hold one at a time (S20, SPEC §4).
    const c2 = client(await login('scheduler-2@example.test'));
    const c3 = client(await login('scheduler-3@example.test'));
    await destroyAll(c2); await destroyAll(c3);
    const a = await c.post('/api/events', body(uniq('cap-a'), t));
    const b = await c2.post('/api/events', body(uniq('cap-b'), t + day));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body.event.state).toBe('scheduled');
    // provision_at = start - preflight; expires_at = end + 48h post-event window.
    expect(new Date(a.body.event.provisionAt).getTime()).toBe(t - day);
    expect(new Date(a.body.event.expiresAt).getTime()).toBe(t + 4 * day);

    const third = await c3.post('/api/events', body(uniq('cap-c'), t + 2 * day));
    expect(third.status).toBe(409);
    expect(third.body.error).toBe('capacity_unavailable');

    // Non-overlapping window is admitted.
    const later = await c.post('/api/events', body(uniq('cap-d'), t + 20 * day));
    expect(later.status).toBe(201);

    // Duplicate live slug is refused.
    const dup = await c.post('/api/events', body(a.body.event.slug, t + 30 * day)); // within the 90-day booking horizon (S25)
    expect(dup.body.error).toBe('slug_taken');

    // Destroying a scheduled (never provisioned) event frees capacity and issues a receipt.
    expect((await c.post(`/api/events/${a.body.event.id}/destroy`, { confirmSlug: 'wrong' })).status).toBe(400);
    expect((await c.post(`/api/events/${a.body.event.id}/destroy`, { confirmSlug: a.body.event.slug })).status).toBe(202);
    await waitForState(c, a.body.event.id, ['destroyed'], 20_000);
    const got = await c.get(`/api/events/${a.body.event.id}`);
    expect(got.body.event.deletionReceipt.wasProvisioned).toBe(false);
    expect(got.body.event.deletionReceipt.trigger).toBe('owner_request');
    expect((await c3.post('/api/events', body(uniq('cap-e'), t + 2 * day))).status).toBe(201);

    await destroyAll(c); await destroyAll(c2); await destroyAll(c3);
  });
});
