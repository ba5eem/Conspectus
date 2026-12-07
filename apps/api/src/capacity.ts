import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { randomToken } from '#shared/crypto.ts';
import { CAPACITY_STATES, DEFAULT_POST_EVENT_SECONDS, LIVE_STATES, computeWindows, peakOccupancy } from '#shared/lifecycle.ts';
import { statsToken } from '#shared/platform.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from './context.ts';
import { effectiveMaxConcurrent, getPlatformSettings } from './platform.ts';
import { requireUser } from './routes/auth.ts';
import { loadEventFor } from './access.ts';

/**
 * Capacity management (S25, ADR 0031).
 *
 * Ingestion tiers, per event and per 10 s window:
 *   reserved      = expected devices × reports per 10 s × 1.5 headroom (at least 50): always honoured,
 *                   never reduced because another researcher creates an event;
 *   opportunistic = up to the hard cap while the platform has spare environments (fewer live events
 *                   than the concurrency limit); withdrawn first when the platform fills up;
 *   protection    = when this event's processing backlog or the host disk passes a threshold, the
 *                   event is held to its reserved rate, and at a severe level ingestion pauses (503).
 * Storage: an application-level quota per event database (Docker volumes don't enforce quotas).
 */
export const CAP = {
  hardCapPer10s: () => Number(process.env.INGEST_EVENT_MSGS_PER_10S ?? 3000),
  storageQuotaBytes: () => Number(process.env.EVENT_STORAGE_QUOTA_MB ?? 4096) * 1024 * 1024,
  backlogProtect: () => Number(process.env.PROTECT_BACKLOG ?? 50_000),
  backlogPause: () => Number(process.env.PAUSE_BACKLOG ?? 200_000),
  diskPauseRatio: () => Number(process.env.PAUSE_DISK_FREE_RATIO ?? 0.05),
  maxDaysAhead: () => Number(process.env.RESERVATION_MAX_DAYS_AHEAD ?? 90),
  maxFutureReservations: () => Number(process.env.RESERVATION_MAX_FUTURE ?? 3),
  maxCancellations30d: () => Number(process.env.RESERVATION_MAX_CANCELLATIONS_30D ?? 5),
  waitlistPerUser: 3,
};

/**
 * Reserved rate: live rate × 3 (at least 100 per 10 s). Since S27 follow-up (ADR 0034) the free tier reports at
 * most every 10 s, so the live rate is small and 3× leaves room for devices catching up on buffered readings
 * while the platform is full (100 devices: 300 per 10 s, the same budget as before at 5 s × 1.5).
 */
export function reservedPer10s(expectedDevices: number, intervalSeconds: number | null | undefined): number {
  const perDevice = 10 / Math.max(1, intervalSeconds ?? 10);
  return Math.min(CAP.hardCapPer10s(), Math.max(100, Math.ceil(expectedDevices * perDevice * 3)));
}

// ---- Load signals (cached: the limiter runs on every ingestion request) ----
let platformCache: { at: number; live: number; max: number; diskFree: number | null } | null = null;
let diskFree: number | null = null;
let diskAt = 0;
/** Host disk from the orchestrator, refreshed in the background: never on the ingestion path's critical time. */
function refreshDisk(ctx: Ctx) {
  if (Date.now() - diskAt < 30_000) return;
  diskAt = Date.now();
  fetch(`${process.env.ORCHESTRATOR_URL ?? 'http://orchestrator:3001'}/stats`, { headers: { authorization: `Bearer ${statsToken(ctx.cfg.masterKey)}` }, signal: AbortSignal.timeout(5000) })
    .then((r) => (r.ok ? r.json() : null))
    .then((st: any) => { if (st?.host?.disk) diskFree = st.host.disk.freeBytes / st.host.disk.totalBytes; })
    .catch(() => { /* keep the last known value */ });
}
async function platformLoad(ctx: Ctx) {
  refreshDisk(ctx);
  if (platformCache && Date.now() - platformCache.at < 10_000) return { ...platformCache, diskFree };
  const [{ n }] = await ctx.sql`SELECT count(*)::int AS n FROM events WHERE state IN ${ctx.sql(LIVE_STATES as string[])} AND NOT is_demo`;
  const max = effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx));
  platformCache = { at: Date.now(), live: n, max, diskFree };
  return platformCache;
}
const eventCache = new Map<string, { at: number; backlog: number; bytes: number; bytesAt: number }>();
/** Releases the cached load of an event whose environment is gone (#73). */
export function forgetEventLoad(eventId: string): void { eventCache.delete(eventId); }
export const eventLoadCacheSize = () => eventCache.size;
async function eventLoad(ev: any, db: any) {
  const hit = eventCache.get(ev.id);
  if (hit && Date.now() - hit.at < 5000) return hit;
  const [{ n }] = await db`SELECT count(*)::int AS n FROM (SELECT 1 FROM telemetry_raw WHERE processed_at IS NULL LIMIT ${CAP.backlogPause() + 1}) t`;
  let bytes = hit?.bytes ?? 0, bytesAt = hit?.bytesAt ?? 0;
  if (Date.now() - bytesAt > 60_000) { [{ bytes }] = await db`SELECT pg_database_size(current_database())::float8 AS bytes`; bytesAt = Date.now(); }
  const v = { at: Date.now(), backlog: n, bytes: Number(bytes), bytesAt };
  eventCache.set(ev.id, v);
  return v;
}

export interface Allowance {
  tier: 'reserved' | 'opportunistic' | 'protected' | 'paused';
  reservedPer10s: number; limitPer10s: number; hardCapPer10s: number;
  backlog: number; storageBytes: number; storageQuotaBytes: number; reason: string | null;
}
export async function allowanceFor(ctx: Ctx, ev: any, db: any): Promise<Allowance> {
  const [p, e] = await Promise.all([platformLoad(ctx), eventLoad(ev, db)]);
  const reserved = reservedPer10s(ev.expected_devices, ev.expected_interval_seconds);
  const base = { reservedPer10s: reserved, hardCapPer10s: CAP.hardCapPer10s(), backlog: e.backlog, storageBytes: e.bytes, storageQuotaBytes: CAP.storageQuotaBytes() };
  if (e.backlog > CAP.backlogPause()) return { ...base, tier: 'paused', limitPer10s: 0, reason: `processing backlog of ${e.backlog} messages: ingestion paused until it drains` };
  if (p.diskFree !== null && p.diskFree < CAP.diskPauseRatio()) return { ...base, tier: 'paused', limitPer10s: 0, reason: 'host disk nearly full: ingestion paused to protect stored data' };
  if (e.backlog > CAP.backlogProtect()) return { ...base, tier: 'protected', limitPer10s: reserved, reason: `processing backlog of ${e.backlog} messages: held to the reserved rate` };
  if (p.live < p.max) return { ...base, tier: 'opportunistic', limitPer10s: CAP.hardCapPer10s(), reason: null };
  return { ...base, tier: 'reserved', limitPer10s: reserved, reason: null };
}

/** Replaces the S20 fixed per-event limit: tiered allowance, protection, storage quota. */
export function tieredIngestLimiter(ctx: Ctx, perDevicePer10s: number) {
  return async (ev: any, db: any, device: { id: string }, count: number) => {
    const a = await allowanceFor(ctx, ev, db);
    if (a.storageBytes > a.storageQuotaBytes) {
      throw new HttpError(507, 'storage_quota_exceeded', `this event has used its storage quota (${Math.round(a.storageQuotaBytes / 1048576)} MiB); export data and contact the operator`, { storageBytes: a.storageBytes, quotaBytes: a.storageQuotaBytes });
    }
    if (a.tier === 'paused') throw new HttpError(503, 'infrastructure_protection', a.reason!, { retryAfterSeconds: 30, tier: a.tier });
    const win = Math.floor(Date.now() / 10_000);
    const devKey = `rl:ing:d:${ev.id}:${device.id}:${win}`;
    const evKey = `rl:ing:e:${ev.id}:${win}`;
    const res = await ctx.redis.multi().incrby(devKey, count).expire(devKey, 20).incrby(evKey, count).expire(evKey, 20).exec();
    const dev = Number(res?.[0]?.[1] ?? 0), evn = Number(res?.[2]?.[1] ?? 0);
    const over = dev > perDevicePer10s ? 'device' : evn > a.limitPer10s ? 'event' : null;
    if (!over) return;
    await ctx.redis.multi().decrby(devKey, count).decrby(evKey, count).exec();
    const retryAfterSeconds = Math.max(1, Math.ceil((10_000 - (Date.now() % 10_000)) / 1000));
    const max = over === 'device' ? perDevicePer10s : a.limitPer10s;
    throw new HttpError(429, 'rate_limited',
      `${over === 'device' ? 'this device' : `this event (${a.tier} allowance)`} may send at most ${max} messages per 10 seconds; nothing in this request was stored, retry after ${retryAfterSeconds} s`,
      { scope: over, limitPer10s: max, retryAfterSeconds, ...(over === 'event' ? { tier: a.tier, reservedPer10s: a.reservedPer10s } : {}) });
  };
}

// ---- Scheduling ----
interface Win { provisionAt: Date; expiresAt: Date; owner?: string }
/** Windows holding capacity that intersect [from, to). Pass a transaction to read under the admission lock. */
export async function holdings(sql: any, from: Date, to: Date): Promise<Win[]> {
  const rows = await sql`SELECT provision_at, expires_at, owner_id FROM events
    WHERE state IN ${sql(CAPACITY_STATES as string[])} AND NOT is_demo AND NOT (destroy_requested_at IS NOT NULL AND provisioned_at IS NULL) AND provision_at < ${to} AND expires_at > ${from}`;
  return rows.map((r: any) => ({ provisionAt: r.provision_at, expiresAt: r.expires_at, owner: r.owner_id }));
}

/**
 * The one occupancy rule shared by admission, the capacity check, alternatives, the calendar and the
 * waiting list (#65): peak simultaneous environments already held during the window, platform-wide and
 * for one account. A new window fits when platform < max and account < accountLimit.
 */
export function occupancy(held: Win[], from: Date, to: Date, userId?: string): { platform: number; account: number } {
  return { platform: peakOccupancy(held, from, to), account: userId ? peakOccupancy(held.filter((h) => h.owner === userId), from, to) : 0 };
}
export async function occupancyOf(sql: any, from: Date, to: Date, userId?: string) {
  return occupancy(await holdings(sql, from, to), from, to, userId);
}

/** Next windows of the same shape that would be admitted (capacity frees only when windows end). */
export async function suggestAlternatives(ctx: Ctx, userId: string, accountLimit: number, startsAt: Date, endsAt: Date, preflightSeconds: number, count = 3) {
  const max = effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx));
  const liveMs = endsAt.getTime() - startsAt.getTime();
  const horizon = new Date(Date.now() + CAP.maxDaysAhead() * 86400_000);
  const held = await holdings(ctx.sql, new Date(startsAt.getTime() - preflightSeconds * 1000), new Date(horizon.getTime() + liveMs + DEFAULT_POST_EVENT_SECONDS * 1000));
  const candidates = [startsAt.getTime(), ...held.map((h) => h.expiresAt.getTime() + preflightSeconds * 1000)]
    .filter((t) => t >= startsAt.getTime() && t <= horizon.getTime()).sort((a, b) => a - b);
  const out: { startsAt: string; endsAt: string }[] = [];
  for (const t of candidates) {
    const s = new Date(Math.ceil(t / 900_000) * 900_000); // round up to 15 min
    const w = computeWindows(s, new Date(s.getTime() + liveMs), preflightSeconds, DEFAULT_POST_EVENT_SECONDS);
    const occ = occupancy(held, w.provisionAt, w.expiresAt, userId);
    if (occ.platform >= max) continue;
    if (accountLimit > 0 && occ.account >= accountLimit) continue;
    if (out.some((o) => Math.abs(new Date(o.startsAt).getTime() - s.getTime()) < 6 * 3600_000)) continue;
    out.push({ startsAt: s.toISOString(), endsAt: new Date(s.getTime() + liveMs).toISOString() });
    if (out.length >= count) break;
  }
  return out;
}

/** Reservation abuse limits (S25): horizon, future reservations, recent cancellations. */
export async function checkReservationAbuse(ctx: Ctx, userId: string, email: string, startsAt: Date): Promise<void> {
  if (startsAt.getTime() > Date.now() + CAP.maxDaysAhead() * 86400_000) {
    throw new HttpError(400, 'too_far_ahead', `reservations can be made at most ${CAP.maxDaysAhead()} days ahead`, { maxDaysAhead: CAP.maxDaysAhead() });
  }
  const [{ future }] = await ctx.sql`SELECT count(*)::int AS future FROM events WHERE owner_id = ${userId} AND state = 'scheduled' AND destroy_requested_at IS NULL`;
  if (future >= CAP.maxFutureReservations()) throw new HttpError(409, 'too_many_reservations', `you can hold at most ${CAP.maxFutureReservations()} future reservations; cancel one first`, { max: CAP.maxFutureReservations() });
  const [{ cancels }] = await ctx.sql`SELECT count(*)::int AS cancels FROM audit_log WHERE actor = ${email} AND action = 'event.reservation_cancelled' AND at > now() - interval '30 days'`;
  if (cancels >= CAP.maxCancellations30d()) throw new HttpError(429, 'reservation_abuse', `you cancelled ${cancels} reservations in the last 30 days; new reservations are paused for now`, { cancellations30d: cancels });
}

export function registerCapacity(app: FastifyInstance, ctx: Ctx): void {
  /** Availability calendar: environments reserved per day (counts only, no event details). */
  app.get('/api/capacity/calendar', async (req) => {
    const user = await requireUser(ctx, req);
    const q = parseBody(z.object({ from: z.coerce.date().optional(), days: z.coerce.number().int().min(1).max(120).default(60) }), req.query);
    const from = new Date((q.from ?? new Date()).toISOString().slice(0, 10) + 'T00:00:00Z');
    const to = new Date(from.getTime() + q.days * 86400_000);
    const max = effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx));
    const held = await holdings(ctx.sql, from, to);
    const days = Array.from({ length: q.days }, (_, i) => {
      const a = new Date(from.getTime() + i * 86400_000), b = new Date(a.getTime() + 86400_000);
      const occ = occupancy(held, a, b, user.id); // peak during the day, the same rule as admission
      return { date: a.toISOString().slice(0, 10), reserved: occ.platform, mine: occ.account, max, available: Math.max(0, max - occ.platform) };
    });
    return { from: from.toISOString(), days, max, horizonDays: CAP.maxDaysAhead() };
  });

  /** Current ingestion allowance and storage for one event (owner and collaborators). */
  app.get('/api/events/:id/capacity', async (req) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'view');
    if (!LIVE_STATES.includes(ev.state)) return { live: false, reservedPer10s: reservedPer10s(ev.expected_devices, ev.expected_interval_seconds) };
    const a = await allowanceFor(ctx, ev, ctx.eventDbs.get(ev));
    const used = Number(await ctx.redis.get(`rl:ing:e:${ev.id}:${Math.floor(Date.now() / 10_000)}`) ?? 0);
    return { live: true, ...a, usedThisWindow: used };
  });

  // ---- Waiting list ----
  app.get('/api/waitlist', async (req) => {
    const user = await requireUser(ctx, req);
    const rows = await ctx.sql`SELECT * FROM waitlist WHERE user_id = ${user.id} ORDER BY created_at DESC LIMIT 20`;
    return { entries: rows.map(waitDto) };
  });
  app.post('/api/waitlist', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const b = parseBody(z.object({ startsAt: z.coerce.date(), endsAt: z.coerce.date(), preflightDays: z.number().int().min(0).max(7).default(1), note: z.string().max(300).default('') }), req.body);
    if (b.endsAt <= b.startsAt || b.startsAt.getTime() < Date.now()) throw new HttpError(400, 'invalid_schedule', 'choose a future window');
    if (b.startsAt.getTime() > Date.now() + CAP.maxDaysAhead() * 86400_000) throw new HttpError(400, 'too_far_ahead', `at most ${CAP.maxDaysAhead()} days ahead`);
    const [{ n }] = await ctx.sql`SELECT count(*)::int AS n FROM waitlist WHERE user_id = ${user.id} AND status IN ('waiting', 'offered')`;
    if (n >= CAP.waitlistPerUser) throw new HttpError(409, 'waitlist_full', `at most ${CAP.waitlistPerUser} active waiting-list entries`);
    const [row] = await ctx.sql`INSERT INTO waitlist (user_id, starts_at, ends_at, preflight_seconds, note) VALUES (${user.id}, ${b.startsAt}, ${b.endsAt}, ${b.preflightDays * 86400}, ${b.note}) RETURNING *`;
    reply.code(201);
    return { entry: waitDto(row) };
  });
  app.delete('/api/waitlist/:wid', async (req) => {
    const user = await requireUser(ctx, req);
    const { wid } = req.params as { wid: string };
    if (!UUID_RE.test(wid)) throw new HttpError(404, 'not_found');
    const rows = await ctx.sql`UPDATE waitlist SET status = 'cancelled' WHERE id = ${wid} AND user_id = ${user.id} AND status IN ('waiting', 'offered') RETURNING 1`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };
  });
}

const waitDto = (r: any) => ({ id: r.id, startsAt: r.starts_at, endsAt: r.ends_at, preflightSeconds: r.preflight_seconds, note: r.note, status: r.status, offeredAt: r.offered_at, offerExpiresAt: r.offer_expires_at, createdAt: r.created_at });

/**
 * Waiting-list matcher (every 60 s, single runner): offers a waiting window to its owner by email when
 * it becomes admissible (first come, first served). Nothing is reserved automatically: the researcher
 * schedules it normally, so capacity is never held for someone who doesn't come back.
 */
export function startWaitlistMatcher(ctx: Ctx, log: { warn: (o: object, m: string) => void }): () => void {
  const me = randomToken(8);
  const tick = async () => {
    const got = await ctx.redis.set('waitlist:lock', me, 'PX', 120_000, 'NX');
    if (!got && (await ctx.redis.get('waitlist:lock')) !== me) return;
    await ctx.sql`UPDATE waitlist SET status = 'expired' WHERE (status = 'waiting' AND starts_at < now()) OR (status = 'offered' AND offer_expires_at < now())`;
    const max = effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx));
    const waiting = await ctx.sql`SELECT w.*, u.email, u.event_quota FROM waitlist w JOIN users u ON u.id = w.user_id WHERE w.status = 'waiting' ORDER BY w.created_at LIMIT 50`;
    for (const w of waiting) {
      const win = computeWindows(w.starts_at, w.ends_at, w.preflight_seconds, DEFAULT_POST_EVENT_SECONDS);
      const held = await holdings(ctx.sql, win.provisionAt, win.expiresAt);
      const accountLimit = w.event_quota ?? ctx.cfg.beta.maxOverlappingEventsPerAccount;
      const occ = occupancy(held, win.provisionAt, win.expiresAt, w.user_id);
      if (occ.platform >= max || (accountLimit > 0 && occ.account >= accountLimit)) continue;
      // Earlier offers for overlapping windows count as tentative holds so two people aren't offered one slot.
      const offers = await ctx.sql`SELECT starts_at, ends_at, preflight_seconds FROM waitlist WHERE status = 'offered' AND starts_at < ${w.ends_at} AND ends_at > ${w.starts_at}`;
      const tentative = offers.map((o: any) => computeWindows(o.starts_at, o.ends_at, o.preflight_seconds, DEFAULT_POST_EVENT_SECONDS));
      if (occupancy([...held, ...tentative], win.provisionAt, win.expiresAt).platform >= max) continue;
      await ctx.sql`UPDATE waitlist SET status = 'offered', offered_at = now(), offer_expires_at = now() + interval '24 hours' WHERE id = ${w.id} AND status = 'waiting'`;
      await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: w.email, subject: 'Conspectus: capacity is available for your waiting-list window',
        text: `Capacity is now available for ${w.starts_at.toISOString()} – ${w.ends_at.toISOString()} (UTC).\n\nSchedule it within 24 hours at ${ctx.cfg.publicBaseUrl}/app. The slot is not held for you: it goes to whoever schedules first.` }).catch(() => {});
      await ctx.sql`INSERT INTO audit_log (actor, action, detail) VALUES ('system', 'waitlist.offered', ${ctx.sql.json({ entry: w.id })})`;
    }
  };
  const t = setInterval(() => { tick().catch((e) => log.warn({ err: (e as Error).message }, 'waitlist matcher failed')); }, Number(process.env.WAITLIST_INTERVAL_MS ?? 60_000));
  setTimeout(() => tick().catch(() => {}), 5000);
  return () => clearInterval(t);
}
