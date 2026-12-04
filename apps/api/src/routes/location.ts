import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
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

  /** Revokes the share's device so it stops counting against the device limit; its readings stay. */
  async function stopShare(ev: any, userId: string): Promise<boolean> {
    const [s] = await ctx.sql`UPDATE location_shares SET stopped_at = now() WHERE event_id = ${ev.id} AND user_id = ${userId} AND stopped_at IS NULL RETURNING device_key`;
    if (!s) return false;
    if (COLLECTING.includes(ev.state) || ev.state === 'post_event') {
      await ctx.eventDbs.get(ev)`UPDATE devices SET revoked_at = now() WHERE device_key = ${s.device_key} AND revoked_at IS NULL`.catch(() => {});
    }
    return true;
  }

  /** The caller's sharing state for this event. */
  app.get('/api/events/:id/location-sharing', async (req) => {
    const { user, ev } = await scope(req, 'view');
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
    const existing = await activeShare(ev, user.id);
    if (existing) {
      await ctx.sql`UPDATE location_shares SET name = ${name} WHERE event_id = ${ev.id} AND user_id = ${user.id}`;
      await db`UPDATE devices SET name = ${name} WHERE device_key = ${existing.device_key}`;
      return { sharing: true, name, deviceId: existing.device_key, intervalSeconds: intervalFor(ev) };
    }
    const deviceId = `phone-${randomUUID().slice(0, 8)}`;
    await createDevice(ctx, db, { deviceId, name, description: 'Shared from the Conspectus iPhone app by an event participant.' } as any);
    await ctx.sql`
      INSERT INTO location_shares (event_id, user_id, device_key, name) VALUES (${ev.id}, ${user.id}, ${deviceId}, ${name})
      ON CONFLICT (event_id, user_id) DO UPDATE SET device_key = EXCLUDED.device_key, name = EXCLUDED.name, started_at = now(), stopped_at = NULL`;
    await audit(user.email, 'location.sharing_started', ev.id, { deviceId });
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
      const active = await ctx.sql`SELECT user_id FROM location_shares WHERE event_id = ${ev.id} AND stopped_at IS NULL`;
      for (const a of active) if (await stopShare(ev, a.user_id)) stopped++;
    }
    await audit(user.email, allowed ? 'location.sharing_allowed' : 'location.sharing_disallowed', ev.id, { stopped });
    return { allowed, stopped };
  });
}

/** Stops a person's shares on one event (removed from the team) or all events (account deletion). */
export async function stopSharesFor(ctx: Ctx, userId: string, eventId?: string): Promise<void> {
  const rows = await ctx.sql`
    UPDATE location_shares SET stopped_at = now() WHERE user_id = ${userId} AND stopped_at IS NULL ${eventId ? ctx.sql`AND event_id = ${eventId}` : ctx.sql``}
    RETURNING event_id, device_key`;
  for (const r of rows) {
    const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${r.event_id}`;
    if (ev && ['preflight', 'active', 'post_event'].includes(ev.state)) {
      await ctx.eventDbs.get(ev)`UPDATE devices SET revoked_at = now() WHERE device_key = ${r.device_key} AND revoked_at IS NULL`.catch(() => {});
    }
  }
}
