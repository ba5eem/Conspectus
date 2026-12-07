import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAILPIT, client, destroyAll, login, uniq, waitFor, waitForState, type Client } from '../helpers.ts';
import { reservedPer10s } from '../../apps/api/src/capacity.ts';

/** Capacity management and scheduling (S25, ADR 0031). */
const day = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const body = (slug: string, start: number, extra: object = {}) => ({ name: slug, slug, startsAt: iso(start), endsAt: iso(start + day), preflightDays: 1, ...extra });

describe('capacity management', () => {
  const accounts: Client[] = [];
  const run = Math.random().toString(36).slice(2, 7); // fresh accounts per run: cancellations count for 30 days
  const as = async (email: string) => { const c = client(await login(email.replace('@', `-${run}@`))); await destroyAll(c); accounts.push(c); return c; };
  afterAll(async () => { for (const c of accounts) await destroyAll(c); });

  it('reserved allowance follows expected devices × reporting rate with headroom', () => {
    expect(reservedPer10s(100, 10)).toBe(300);  // 100 devices × 1 msg / 10 s × 3 (catch-up headroom, ADR 0034)
    expect(reservedPer10s(100, 5)).toBe(600);
    expect(reservedPer10s(100, null)).toBe(300); // default interval: the free tier's 10 s
    expect(reservedPer10s(2, 60)).toBe(100);    // floor
    expect(reservedPer10s(10_000, 1)).toBe(3000); // hard cap
  });

  it('admits a window spanning two disjoint reservations (peak occupancy, not overlap count) and agrees across check and calendar (#65)', async () => {
    const hour = 3600_000;
    const t = Math.ceil((Date.now() + 84 * day) / hour) * hour; // clear of the other tests' windows (70 and 80 days)
    const post = 48 * hour; // default post-event window; preflight 0, so lifecycle = [start, end + 48 h)
    const mkb = (slug: string, start: number, liveH: number) => ({ name: slug, slug, startsAt: iso(start), endsAt: iso(start + liveH * hour), preflightDays: 0 });
    const [x, y, z, q] = [await as('peak-x@example.test'), await as('peak-y@example.test'), await as('peak-z@example.test'), await as('peak-q@example.test')];
    // x holds two lifecycle windows that touch at a boundary but never overlap: [t, t+49h) and [t+49h, t+98h)
    expect((await x.post('/api/events', mkb(uniq('peak-a'), t, 1))).status).toBe(201);
    expect((await x.post('/api/events', mkb(uniq('peak-b'), t + hour + post, 1))).status).toBe(201);
    // y asks for [t, t+98h): it intersects both, but only one is held at any instant, so with max 2 it fits
    const check = (await y.get(`/api/events/capacity-check?startsAt=${iso(t)}&endsAt=${iso(t + 50 * hour)}&preflightDays=0`)).body;
    expect(check).toMatchObject({ available: true, platform: { reserved: 1, max: 2 } });
    expect((await y.post('/api/events', mkb(uniq('peak-c'), t, 50))).status).toBe(201);
    // now the peak is 2 everywhere in that span: a true overlap is refused, and check and calendar agree
    const full = await z.post('/api/events', mkb(uniq('peak-d'), t + 10 * hour, 1));
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ error: 'capacity_unavailable', overlapping: 2, max: 2 });
    expect((await z.get(`/api/events/capacity-check?startsAt=${iso(t + 10 * hour)}&endsAt=${iso(t + 11 * hour)}&preflightDays=0`)).body).toMatchObject({ available: false, platform: { reserved: 2 } });
    const cal = (await z.get(`/api/capacity/calendar?from=${iso(t)}&days=1`)).body;
    expect(cal.days[0]).toMatchObject({ reserved: 2, available: 0 });
    // per-account limit (1): x's windows are disjoint, but a new x window overlapping one of them is refused
    const own = await x.post('/api/events', mkb(uniq('peak-e'), t + 20 * hour, 1));
    expect(own.status).toBe(409);
    // a window after everything ends is admitted (alternatives use the same rule)
    expect((await q.post('/api/events', mkb(uniq('peak-f'), t + 98 * hour, 1))).status).toBe(201);
  }, 60_000);

  it('calendar shows reserved windows; a full window is refused with alternatives; the waiting list offers it when freed', async () => {
    const t = Date.now() + 70 * day;
    const [a, b, c] = [await as('cap-a@example.test'), await as('cap-b@example.test'), await as('cap-c@example.test')];
    const ea = await a.post('/api/events', body(uniq('cap-a'), t));
    expect(ea.status).toBe(201);
    const confirm = await waitFor(async () => {
      const r: any = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"cap-a-${run}@example.test" subject:"reservation confirmed"`)}`)).json();
      return r.messages?.[0] ?? null;
    }, 15_000, 500, 'confirmation email');
    expect(confirm.Snippet).toMatch(/is reserved/);
    expect((await b.post('/api/events', body(uniq('cap-b'), t + 3600_000))).status).toBe(201);
    const cal = (await a.get(`/api/capacity/calendar?from=${iso(t)}&days=3`)).body;
    expect(cal.days[0]).toMatchObject({ reserved: 2, max: 2, available: 0, mine: 1 });
    expect(JSON.stringify(cal)).not.toMatch(/cap-a-|cap-b-/); // counts only, no event details

    const full = await c.post('/api/events', body(uniq('cap-c'), t));
    expect(full.status).toBe(409);
    expect(full.body.error).toBe('capacity_unavailable');
    expect(full.body.alternatives.length).toBeGreaterThan(0);
    const alt = full.body.alternatives[0];
    expect(new Date(alt.startsAt).getTime()).toBeGreaterThan(t); // after the blockers free up
    const check = (await c.get(`/api/events/capacity-check?startsAt=${iso(t)}&endsAt=${iso(t + day)}&preflightDays=1`)).body;
    expect(check).toMatchObject({ available: false });
    expect(check.alternatives[0].startsAt).toBe(alt.startsAt);

    const w = await c.post('/api/waitlist', { startsAt: iso(t), endsAt: iso(t + day), preflightDays: 1, note: 'field week' });
    expect(w.status).toBe(201);
    // Cancelling a blocker frees the window; the matcher offers it to the waiting researcher by email.
    expect((await a.post(`/api/events/${ea.body.event.id}/cancel`)).status).toBe(202);
    const offered = await waitFor(async () => (await c.get('/api/waitlist')).body.entries.find((e: any) => e.status === 'offered'), 60_000, 1000, 'waitlist offer');
    expect(offered.offerExpiresAt).toBeTruthy();
    const created = await c.post('/api/events', body(uniq('cap-c2'), t));
    expect(created.status).toBe(201);
    expect((await c.get('/api/waitlist')).body.entries[0].status).toBe('fulfilled');
    // The alternative suggested earlier is admitted too (for another account).
    const d = await as('cap-d@example.test');
    expect((await d.post('/api/events', { name: 'alt', slug: uniq('alt'), startsAt: alt.startsAt, endsAt: alt.endsAt, preflightDays: 1 })).status).toBe(201);
  }, 120_000);

  it('cancel works only before provisioning; cancelled reservations get a receipt', async () => {
    const e = await as('cap-cancel@example.test');
    const r = await e.post('/api/events', body(uniq('cc'), Date.now() + 80 * day));
    expect((await e.post(`/api/events/${r.body.event.id}/cancel`)).status).toBe(202);
    const done = await waitForState(e, r.body.event.id, ['destroyed'], 30_000);
    expect(done.deletionReceipt).toMatchObject({ wasProvisioned: false, trigger: 'owner_request' });
    expect((await e.post(`/api/events/${r.body.event.id}/cancel`)).body.error).toBe('not_cancellable');
  });

  it('reservation abuse limits: horizon, future reservations, repeated cancellations', async () => {
    const x = await as('cap-abuse@example.test');
    expect((await x.post('/api/events', body(uniq('far'), Date.now() + 100 * day))).body.error).toBe('too_far_ahead');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await x.post('/api/events', body(uniq(`fut${i}`), Date.now() + (10 + i * 10) * day));
      expect(r.status).toBe(201);
      ids.push(r.body.event.id);
    }
    expect((await x.post('/api/events', body(uniq('fut3'), Date.now() + 50 * day))).body.error).toBe('too_many_reservations');
    for (const id of ids) await x.post(`/api/events/${id}/cancel`);
    for (let i = 0; i < 2; i++) {
      const r = await x.post('/api/events', body(uniq(`cyc${i}`), Date.now() + 15 * day));
      await x.post(`/api/events/${r.body.event.id}/cancel`);
    }
    const blocked = await x.post('/api/events', body(uniq('cyc9'), Date.now() + 15 * day));
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: 'reservation_abuse', cancellations30d: 5 });
  }, 60_000);

  it('a live event reports its ingestion tier, reserved rate and storage', async () => {
    const y = await as('cap-live@example.test');
    const r = await y.post('/api/events', { name: 'live', slug: uniq('cl'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, expectedDevices: 50, expectedIntervalSeconds: 10 });
    const ev = await waitForState(y, r.body.event.id, ['preflight', 'active']);
    const a = (await y.get(`/api/events/${ev.id}/capacity`)).body;
    expect(a).toMatchObject({ live: true, reservedPer10s: 150, hardCapPer10s: 3000, backlog: 0 });
    expect(['opportunistic', 'reserved']).toContain(a.tier);
    expect(a.storageBytes).toBeGreaterThan(0);
    expect(a.storageQuotaBytes).toBe(4096 * 1024 * 1024);
  }, 200_000);
});
