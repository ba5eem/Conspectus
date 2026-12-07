import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { minIntervalFor } from '#shared/tiers.ts';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, type Need } from '../access.ts';
import { ingestMessages } from '../ingest-core.ts';
import { requireUser } from './auth.ts';
import { createDevice } from './research.ts';

/**
 * Guest location sharing (I3, ADR 0041). Anyone with access to an event (usually an invited observer, from the
 * iPhone app) may opt in to appear on its map as a device, and stop at any time. The server holds the device
 * identity: the phone posts positions with its session, never a device token, so stopping, the owner's switch,
 * removal from the event and account deletion all take effect on the next upload.
 *
 * Positions are stored as ordinary telemetry under the event's own latitude/longitude field names, so they
 * behave like any device's readings (map, playback, geofence alerts, exports). Readings already shared stay
 * with the event until it is deleted.
 */
const COLLECTING = ['preflight', 'active'];
const MAX_POINTS = 100;
const DEFAULT_INTERVAL_S = 30;

const nameSchema = z.string().trim().min(1).max(60);
/**
 * Participants' phones are known from location_shares (kept, without the person, after account deletion) and,
 * as a second marker inside the event database, by this fixed description on a phone-* device. Never shown on
 * public pages (#56).
 */
export const PARTICIPANT_DESCRIPTION = 'Shared from the Conspectus iPhone app by an event participant.';
/** One stable device per person and event, so repeated or concurrent opt-ins converge on it (#60). */
const deviceKeyFor = (eventId: string, userId: string) => `phone-${createHash('sha256').update(`${eventId}:${userId}`).digest('hex').slice(0, 10)}`;
const HOLDS_DEVICES = ['preflight', 'active', 'post_event'];

/**
 * Device keys of participants' phones on an event, past and present: the location_shares rows (kept, without
 * the person, after account deletion) plus devices marked in the event database. Public views exclude them.
 */
export async function participantDeviceKeys(ctx: Ctx, ev: any, db: any): Promise<Set<string>> {
  const keys = new Set<string>((await ctx.sql`SELECT device_key FROM location_shares WHERE event_id = ${ev.id}`).map((r: any) => r.device_key));
  const marked = await db`SELECT device_key FROM devices WHERE description = ${PARTICIPANT_DESCRIPTION} AND device_key LIKE 'phone-%'`;
  for (const r of marked) keys.add(r.device_key);
  return keys;
}

/**
 * Brings the two stores into agreement (#60): the control database says who is sharing (location_shares), the
 * event database holds the devices. A share is active only if its device exists and isn't revoked; a phone
 * device is unrevoked only while its share is active. Safe to repeat; run after every transition and
 * periodically, so a transition interrupted between the two stores converges.
 */
export async function reconcileShares(ctx: Ctx, ev: any): Promise<{ stopped: number; revoked: number }> {
  if (!HOLDS_DEVICES.includes(ev.state)) return { stopped: 0, revoked: 0 };
  const db = ctx.eventDbs.get(ev);
  const shares = await ctx.sql`SELECT device_key, stopped_at FROM location_shares WHERE event_id = ${ev.id}`;
  const active = new Set<string>(shares.filter((r: any) => !r.stopped_at).map((r: any) => r.device_key));
  const devices = await db`SELECT device_key, revoked_at FROM devices WHERE device_key IN ${db([...shares.map((r: any) => r.device_key), ''])}
    OR (description = ${PARTICIPANT_DESCRIPTION} AND device_key LIKE 'phone-%')`;
  const usable = new Set<string>(devices.filter((d: any) => !d.revoked_at).map((d: any) => d.device_key));
  let stopped = 0, revoked = 0;
  for (const key of active) {
    if (usable.has(key)) continue;
    stopped += (await ctx.sql`UPDATE location_shares SET stopped_at = now() WHERE event_id = ${ev.id} AND device_key = ${key} AND stopped_at IS NULL RETURNING 1`).length;
  }
  const stray = [...usable].filter((k) => !active.has(k));
  if (stray.length) revoked = (await db`UPDATE devices SET revoked_at = now() WHERE device_key IN ${db(stray)} AND revoked_at IS NULL RETURNING 1`).length;
  return { stopped, revoked };
}
const pointSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9._:-]+$/),
  t: z.string().datetime({ offset: true }),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100_000).optional(),
});

export function registerLocation(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need) {
    const user = await requireUser(ctx, req);
    return { user, ...(await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need)) };
  }
  const audit = (actor: string, action: string, eventId: string, detail: object) =>
    ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${actor}, ${action}, ${eventId}, ${ctx.sql.json(detail as any)})`;

  /** The event's latitude/longitude field names, or null when its schema doesn't place devices on the map. */
  async function positionFields(ev: any): Promise<{ latitude: string; longitude: string; keep: boolean } | null> {
    const [row] = await ctx.eventDbs.get(ev)`SELECT definition FROM schema_versions ORDER BY version DESC LIMIT 1`.catch(() => []);
    const def = row?.definition;
    const lat = def?.mapping?.latitude, lon = def?.mapping?.longitude;
    if (!lat || !lon) return null;
    return { latitude: lat, longitude: lon, keep: def.additionalFields !== 'reject' };
  }

  const intervalFor = (ev: any) => Math.max(minIntervalFor(ev.tier), ev.expected_interval_seconds ?? DEFAULT_INTERVAL_S);

  /** Why sharing isn't possible right now, or null. */
  async function unavailable(ev: any): Promise<{ code: string; message: string } | null> {
    if (!ev.guest_location_sharing) return { code: 'sharing_off', message: 'the event owner has turned off location sharing for this event' };
    if (!COLLECTING.includes(ev.state)) return { code: 'event_not_live', message: 'location sharing is available while the event is live' };
    if (!(await positionFields(ev))) return { code: 'no_position_fields', message: "this event's map isn't set up to show positions yet" };
    return null;
  }

  async function activeShare(ev: any, userId: string) {
    const [s] = await ctx.sql`SELECT device_key, name, started_at FROM location_shares WHERE event_id = ${ev.id} AND user_id = ${userId} AND stopped_at IS NULL`;
    return s ?? null;
  }

  /**
   * Stops a share. The device is revoked first (it stops counting against the device limit; its readings stay),
   * then the share is marked stopped, so an interruption leaves at worst a stopped device with an active share,
   * which reconcileShares() repairs. Repeating it is harmless.
   */
  async function stopShare(ev: any, userId: string): Promise<boolean> {
    const [s] = await ctx.sql`SELECT device_key FROM location_shares WHERE event_id = ${ev.id} AND user_id = ${userId} AND stopped_at IS NULL`;
    if (!s) return false;
    if (HOLDS_DEVICES.includes(ev.state)) await ctx.eventDbs.get(ev)`UPDATE devices SET revoked_at = now() WHERE device_key = ${s.device_key} AND revoked_at IS NULL`;
    const r = await ctx.sql`UPDATE location_shares SET stopped_at = now() WHERE event_id = ${ev.id} AND user_id = ${userId} AND device_key = ${s.device_key} AND stopped_at IS NULL RETURNING 1`;
    return r.length > 0;
  }

  /**
   * The person's one device on this event, created on first opt-in and reactivated (renamed, unrevoked) after
   * that. Concurrent calls converge: the key is deterministic and creation is conflict-safe.
   */
  async function ensureDevice(ev: any, db: any, key: string, name: string): Promise<void> {
    const [d] = await db`SELECT revoked_at FROM devices WHERE device_key = ${key}`;
    if (!d) {
      try { await createDevice(ctx, db, { deviceId: key, name, description: PARTICIPANT_DESCRIPTION } as any); return; }
      catch (e) { if (!(e instanceof HttpError && e.code === 'device_exists')) throw e; } // a concurrent call made it
    }
    await db.begin(async (tx: any) => {
      await tx`SELECT pg_advisory_xact_lock(7101)`; // same lock as createDevice: the device limit applies to reactivation
      const [cur] = await tx`SELECT revoked_at FROM devices WHERE device_key = ${key} FOR UPDATE`;
      if (cur?.revoked_at) {
        const [{ n }] = await tx`SELECT count(*)::int AS n FROM devices WHERE revoked_at IS NULL`;
        const max = ctx.cfg.beta.maxDevicesPerEvent;
        if (n >= max) throw new HttpError(409, 'beta_limit', `events can have at most ${max} active devices (revoke unused devices to free a slot)`, { limit: 'devices', max });
      }
      await tx`UPDATE devices SET name = ${name}, revoked_at = NULL, description = ${PARTICIPANT_DESCRIPTION} WHERE device_key = ${key}`;
    });
  }

  /** The caller's sharing state for this event. */
  app.get('/api/events/:id/location-sharing', async (req) => {
    const { user, ev } = await scope(req, 'view');
    await reconcileShares(ctx, ev).catch(() => {}); // repairs an interrupted transition before reporting the state
    const share = await activeShare(ev, user.id);
    const why = await unavailable(ev);
    return {
      available: !why, reason: why?.code ?? null, message: why?.message ?? null,
      sharing: !!share && !why, name: share?.name ?? null, deviceId: share?.device_key ?? null, since: share?.started_at ?? null,
      intervalSeconds: intervalFor(ev), endsAt: ev.ends_at,
    };
  });

  /** Opt in (or rename while sharing). */
  app.put('/api/events/:id/location-sharing', async (req) => {
    const { user, ev } = await scope(req, 'view');
    const { name } = parseBody(z.object({ name: nameSchema }), req.body);
    const why = await unavailable(ev);
    if (why) throw new HttpError(409, why.code, why.message);
    const db = ctx.eventDbs.get(ev);
    // The person's device key: the one they used before on this event, else a deterministic one (#60).
    const [prev] = await ctx.sql`SELECT device_key, stopped_at FROM location_shares WHERE event_id = ${ev.id} AND user_id = ${user.id}`;
    const deviceId: string = prev?.device_key ?? deviceKeyFor(ev.id, user.id);
    const starting = !prev || prev.stopped_at !== null;
    // Device first, then the share: an interruption leaves an unshared device, which reconcileShares() revokes
    // and the next opt-in reactivates. Both steps are idempotent, so a retry converges.
    await ensureDevice(ev, db, deviceId, name);
    await ctx.sql`
      INSERT INTO location_shares (event_id, user_id, device_key, name) VALUES (${ev.id}, ${user.id}, ${deviceId}, ${name})
      ON CONFLICT (event_id, user_id) WHERE user_id IS NOT NULL
      DO UPDATE SET name = EXCLUDED.name, started_at = CASE WHEN location_shares.stopped_at IS NULL THEN location_shares.started_at ELSE now() END, stopped_at = NULL`;
    if (starting) await audit(user.email, 'location.sharing_started', ev.id, { deviceId });
    return { sharing: true, name, deviceId, intervalSeconds: intervalFor(ev) };
  });

  /** Opt out. Readings already shared stay with the event. */
  app.delete('/api/events/:id/location-sharing', async (req) => {
    const { user, ev } = await scope(req, 'view');
    if (await stopShare(ev, user.id)) await audit(user.email, 'location.sharing_stopped', ev.id, {});
    return { sharing: false };
  });

  /**
   * Positions from the phone, oldest first (a queued backlog after being offline is fine). Answers 409 with
   * `not_sharing` once sharing has stopped for any reason, so the app stops too.
   */
  app.post('/api/events/:id/locations', async (req) => {
    const { user, ev } = await scope(req, 'view');
    const { points } = parseBody(z.object({ points: z.array(pointSchema).min(1).max(MAX_POINTS) }), req.body);
    const why = await unavailable(ev);
    if (why) throw new HttpError(409, why.code, why.message);
    const share = await activeShare(ev, user.id);
    if (!share) throw new HttpError(409, 'not_sharing', 'you are not sharing your location with this event');
    const fields = (await positionFields(ev))!;
    const db = ctx.eventDbs.get(ev, 'ingest');
    const [device] = await db`SELECT id, device_key, token_hash FROM devices WHERE device_key = ${share.device_key} AND revoked_at IS NULL`;
    if (!device) {
      await ctx.sql`UPDATE location_shares SET stopped_at = now() WHERE event_id = ${ev.id} AND user_id = ${user.id} AND stopped_at IS NULL`;
      throw new HttpError(409, 'not_sharing', 'your shared device was removed from this event');
    }
    const messages = points.map((p) => ({
      message_id: p.id, timestamp: p.t, [fields.latitude]: p.lat, [fields.longitude]: p.lon,
      ...(fields.keep && p.accuracy !== undefined ? { accuracy_m: Math.round(p.accuracy * 10) / 10 } : {}),
    }));
    const r = await ingestMessages(ev, db, device as any, messages, 'phone', { positionOnly: true });
    return { accepted: r.accepted, duplicates: r.duplicates, rejected: r.rejected, intervalSeconds: intervalFor(ev),
      results: r.results.filter((x) => x.status === 'rejected').map((x) => ({ id: x.message_id, errors: x.errors, code: x.code })) };
  });

  /** Owner and administrators: who is sharing, and the event-wide switch. */
  app.get('/api/events/:id/location-shares', async (req) => {
    const { ev } = await scope(req, 'edit');
    const rows = await ctx.sql`
      SELECT s.device_key, s.name, s.started_at, s.stopped_at, u.email FROM location_shares s JOIN users u ON u.id = s.user_id
      WHERE s.event_id = ${ev.id} ORDER BY s.started_at`;
    return { allowed: ev.guest_location_sharing, shares: rows.map((r: any) => ({ deviceId: r.device_key, name: r.name, email: r.email, since: r.started_at, stoppedAt: r.stopped_at })) };
  });

  app.patch('/api/events/:id/location-shares', async (req) => {
    const { user, ev } = await scope(req, 'own');
    const { allowed } = parseBody(z.object({ allowed: z.boolean() }), req.body);
    await ctx.sql`UPDATE events SET guest_location_sharing = ${allowed} WHERE id = ${ev.id}`;
    let stopped = 0;
    if (!allowed) {
      const active = await ctx.sql`SELECT user_id FROM location_shares WHERE event_id = ${ev.id} AND stopped_at IS NULL AND user_id IS NOT NULL`;
      for (const a of active) if (await stopShare(ev, a.user_id)) stopped++;
      await ctx.sql`UPDATE location_shares SET stopped_at = now() WHERE event_id = ${ev.id} AND stopped_at IS NULL`; // pseudonymized rows
      await reconcileShares(ctx, ev);
    }
    await audit(user.email, allowed ? 'location.sharing_allowed' : 'location.sharing_disallowed', ev.id, { stopped });
    return { allowed, stopped };
  });
}

/**
 * Stops a person's shares on one event (removed from the team) or all events (account deletion). The share is
 * marked stopped first here (access is being withdrawn, so uploads must stop at once); reconcileShares()
 * revokes the device now, or later if the event database can't be reached.
 */
export async function stopSharesFor(ctx: Ctx, userId: string, eventId?: string): Promise<void> {
  const rows = await ctx.sql`
    UPDATE location_shares SET stopped_at = now() WHERE user_id = ${userId} AND stopped_at IS NULL ${eventId ? ctx.sql`AND event_id = ${eventId}` : ctx.sql``}
    RETURNING event_id`;
  for (const id of new Set(rows.map((r: any) => r.event_id))) {
    const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${id}`;
    if (ev) await reconcileShares(ctx, ev).catch(() => { /* the periodic reconciler retries */ });
  }
}

/** Every 5 minutes: reconcile shares on live events, so interrupted transitions converge without a request. */
export function startShareReconciler(ctx: Ctx, log: { warn: (o: object, m: string) => void }): () => void {
  const run = async () => {
    if (!(await ctx.redis.set('reconcile:shares:lock', '1', 'PX', 240_000, 'NX').catch(() => null))) return;
    const evs = await ctx.sql`SELECT e.* FROM events e WHERE e.state IN ${ctx.sql(HOLDS_DEVICES)} AND EXISTS (SELECT 1 FROM location_shares s WHERE s.event_id = e.id)`;
    for (const ev of evs) await reconcileShares(ctx, ev).catch((e) => log.warn({ eventId: ev.id, err: (e as Error).message }, 'share reconciliation failed'));
  };
  const t = setInterval(() => void run().catch(() => {}), 300_000);
  t.unref();
  return () => clearInterval(t);
}
