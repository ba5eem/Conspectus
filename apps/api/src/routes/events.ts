import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { shortId } from '#shared/crypto.ts';
import { validateSlug } from '#shared/config.ts';
import { WAKE_CHANNEL } from '#shared/names.ts';
import {
  CAPACITY_STATES, DEFAULT_POST_EVENT_SECONDS, MAX_EVENT_DURATION_SECONDS, MAX_PREFLIGHT_SECONDS, computeWindows,
} from '#shared/lifecycle.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { requireUser } from './auth.ts';
import { loadEventFor } from '../access.ts';
import { disclosure } from './public.ts';
import { effectiveMaxConcurrent, getPlatformSettings } from '../platform.ts';
import { resolveTemplate } from './templates.ts';
import { telemetrySchemaDef } from '#shared/telemetry.ts';
import { blueprintSchema } from '#shared/templates.ts';
import { baseHostOf, eventBaseUrl } from '../hosts.ts';
import { checkReservationAbuse, reservedPer10s, suggestAlternatives } from '../capacity.ts';
import { assertReportingInterval } from '../tierlimits.ts';
import { minIntervalFor, tierOf } from '#shared/tiers.ts';

/** Limits shown to researchers (SPEC §4, ADR 0042); the same values are enforced above. */
export const betaLimits = (ctx: Ctx) => ({
  maxDevicesPerEvent: ctx.cfg.beta.maxDevicesPerEvent,
  minReportIntervalSeconds: minIntervalFor('free'),
  limitsUrl: `${ctx.cfg.publicBaseUrl}/free`,
  maxPreflightDays: MAX_PREFLIGHT_SECONDS / 86400,
  maxLiveHours: ctx.cfg.beta.maxLiveSeconds / 3600,
  maxPostEventHours: DEFAULT_POST_EVENT_SECONDS / 3600,
  eventsPerAccount: ctx.cfg.beta.maxOverlappingEventsPerAccount,
});

export function eventDto(ctx: Ctx, e: any, receipt?: any) {
  return {
    /** The caller's role (ADR 0017), when known. */
    role: e.my_role ?? 'owner',
    id: e.id, name: e.name, slug: e.slug, description: e.description, timezone: e.timezone,
    state: e.state, startsAt: e.starts_at, endsAt: e.ends_at, provisionAt: e.provision_at, expiresAt: e.expires_at,
    preflightSeconds: e.preflight_seconds, postEventSeconds: e.post_event_seconds, expectedDevices: e.expected_devices,
    expectedIntervalSeconds: e.expected_interval_seconds ?? null,
    tier: tierOf(e.tier).id, tierLabel: tierOf(e.tier).label, minReportIntervalSeconds: minIntervalFor(e.tier),
    mapCenter: { lat: e.map_center_lat, lon: e.map_center_lon, zoom: e.map_zoom },
    provisionedAt: e.provisioned_at, destroyedAt: e.destroyed_at, destroyRequestedAt: e.destroy_requested_at,
    provisionMs: e.provision_ms, teardownMs: e.teardown_ms, lastError: e.last_error,
    // Event host (ADR 0011); the path-based /api/v1/ingest/<slug>/... form on the app host still works.
    eventUrl: eventBaseUrl(ctx.cfg.publicBaseUrl, e.slug),
    ingestUrl: `${eventBaseUrl(ctx.cfg.publicBaseUrl, e.slug)}/api/v1/telemetry`,
    websocketUrl: `${eventBaseUrl(ctx.cfg.publicBaseUrl, e.slug).replace(/^http/, 'ws')}/api/v1/ws`,
    mqtt: {
      url: process.env.PUBLIC_MQTT_URL ?? 'mqtt://localhost:1883',
      tlsUrl: process.env.PUBLIC_MQTTS_URL ?? `mqtts://${e.slug}.${baseHostOf(ctx.cfg.publicBaseUrl)}:8883`,
      username: e.slug,
      telemetryTopic: `conspectus/v1/${e.slug}/devices/<device_id>/telemetry`,
      ackTopic: `conspectus/v1/${e.slug}/devices/<device_id>/ack`,
    },
    template: e.template_name ? { name: e.template_name, appliedAt: e.template_applied_at ?? null } : null,
    visibility: e.visibility ?? 'private',
    guestLocationSharing: e.guest_location_sharing ?? true,
    ...(e.visibility === 'public' ? { publicUrl: `${ctx.cfg.publicBaseUrl}/p/${e.slug}` } : {}),
    // Access settings are for the owner and administrators only (ADR 0018).
    ...((e.my_role ?? 'owner') !== 'observer' ? { access: { public: e.public_settings ?? { fields: [], alerts: false }, dashboardCidrs: e.dashboard_cidrs ?? [], ingestCidrs: e.ingest_cidrs ?? [], disclosure: disclosure(e) } } : {}),
    ...(receipt ? { deletionReceipt: receipt } : {}),
  };
}


const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().toLowerCase(),
  description: z.string().max(2000).default(''),
  timezone: z.string().max(64).default('UTC').refine((tz) => {
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
  }, 'unknown IANA timezone'),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  preflightDays: z.number().int().min(0).max(7).optional(),
  preflightSeconds: z.number().int().min(0).max(MAX_PREFLIGHT_SECONDS).optional(),
  postEventSeconds: z.number().int().min(0).max(DEFAULT_POST_EVENT_SECONDS).optional(),
  expectedDevices: z.number().int().min(1).max(10_000).default(10),
  /** Expected reporting interval in seconds (S20; used for capacity estimates and offline status). */
  expectedIntervalSeconds: z.number().int().min(1).max(86_400).optional(),
  mapCenter: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180), zoom: z.number().min(0).max(20).default(12) }).optional(),
  /** Event template (ADR 0023): built-in id or one of the caller's templates. */
  templateId: z.string().max(64).optional(),
  /** Telemetry schema chosen in the creation wizard (S23); applied when the environment is ready. */
  schema: telemetrySchemaDef.optional(),
});

export function registerEvents(app: FastifyInstance, ctx: Ctx): void {
  const wake = () => ctx.redis.publish(WAKE_CHANNEL, '1').catch(() => 0);

  app.post('/api/events', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const b = parseBody(createSchema, req.body);
    const resolved = b.templateId ? await resolveTemplate(ctx, user, b.templateId) : null;
    // A wizard-chosen schema overrides the template's (or forms a schema-only blueprint).
    const template = b.schema
      ? { name: resolved?.name ?? 'Setup wizard', blueprint: blueprintSchema.parse({ ...(resolved?.blueprint ?? {}), schema: b.schema }) }
      : resolved;
    const mapCenter = b.mapCenter ?? template?.blueprint.mapCenter ?? { lat: 45.4044247, lon: 12.222526, zoom: 11 }; // Venice (issue #25)
    const slugErr = validateSlug(b.slug);
    if (slugErr) throw new HttpError(400, 'invalid_slug', slugErr);
    const now = Date.now();
    if (b.startsAt.getTime() < now - 5 * 60_000) throw new HttpError(400, 'invalid_schedule', 'startsAt must not be in the past');
    if (b.endsAt <= b.startsAt) throw new HttpError(400, 'invalid_schedule', 'endsAt must be after startsAt');
    if ((b.endsAt.getTime() - b.startsAt.getTime()) / 1000 > MAX_EVENT_DURATION_SECONDS) throw new HttpError(400, 'invalid_schedule', 'events can last at most 31 days');
    // Standard limits (SPEC §4, ADR 0042): live operation is limited (default 3 days) and so is the device count.
    const beta = ctx.cfg.beta;
    if ((b.endsAt.getTime() - b.startsAt.getTime()) / 1000 > beta.maxLiveSeconds) {
      throw new HttpError(400, 'beta_limit', `events can run for at most ${Math.round(beta.maxLiveSeconds / 3600)} hours of live operation`, { limit: 'live_duration', maxHours: beta.maxLiveSeconds / 3600 });
    }
    if (b.expectedDevices > beta.maxDevicesPerEvent) {
      throw new HttpError(400, 'beta_limit', `events can have at most ${beta.maxDevicesPerEvent} devices`, { limit: 'devices', max: beta.maxDevicesPerEvent });
    }
    // New events get the standard limits; operators can move an event to another tier (ADR 0034).
    assertReportingInterval('free', b.expectedIntervalSeconds);
    // Short windows in seconds are a development/test affordance only.
    if ((b.preflightSeconds !== undefined || b.postEventSeconds !== undefined) && !ctx.cfg.devFastLifecycle) {
      throw new HttpError(400, 'invalid_schedule', 'preflightSeconds/postEventSeconds are only allowed with DEV_FAST_LIFECYCLE');
    }
    const preflight = b.preflightSeconds ?? (b.preflightDays ?? template?.blueprint.preflightDays ?? 7) * 86400;
    const postEvent = b.postEventSeconds ?? DEFAULT_POST_EVENT_SECONDS;
    const { provisionAt, expiresAt } = computeWindows(b.startsAt, b.endsAt, preflight, postEvent);

    // Operator controls (ADR 0019): paused creation, per-owner quota, global capacity override.
    const platform = await getPlatformSettings(ctx);
    if (platform.eventCreationPaused) throw new HttpError(403, 'event_creation_paused', 'creating new events is temporarily paused by the platform operator');
    const maxConcurrent = effectiveMaxConcurrent(ctx, platform);
    await checkReservationAbuse(ctx, user.id, user.email, b.startsAt);
    let ev: any;
    try { ev = await ctx.sql.begin(async (tx) => {
      // Serialize admission decisions.
      await tx`SELECT pg_advisory_xact_lock(4242)`;
      if (platform.eventsPerOwner > 0) {
        const [{ mine }] = await tx`SELECT count(*)::int AS mine FROM events WHERE owner_id = ${user.id} AND state <> 'destroyed'`;
        if (mine >= platform.eventsPerOwner) throw new HttpError(403, 'quota_exceeded', `you can have at most ${platform.eventsPerOwner} events at a time`);
      }
      // Standard limits (SPEC §4): one provisioned event per account at a time (lifecycle windows may not overlap).
      const [quotaRow] = await tx`SELECT event_quota FROM users WHERE id = ${user.id}`;
      const accountLimit = quotaRow?.event_quota ?? beta.maxOverlappingEventsPerAccount;
      if (accountLimit > 0) {
        const [{ own }] = await tx`SELECT count(*)::int AS own FROM events
          WHERE owner_id = ${user.id} AND state IN ${tx(CAPACITY_STATES as string[])} AND NOT is_demo AND NOT (destroy_requested_at IS NOT NULL AND provisioned_at IS NULL)
            AND provision_at < ${expiresAt} AND expires_at > ${provisionAt}`;
        if (own >= accountLimit) {
          throw new HttpError(409, 'beta_limit', `your account may hold ${accountLimit} provisioned event${accountLimit === 1 ? '' : 's'} at a time; this event's window overlaps one you already have`, { limit: 'events_per_account', max: accountLimit });
        }
      }
      const [{ n }] = await tx`
        SELECT count(*)::int AS n FROM events
        WHERE state IN ${tx(CAPACITY_STATES as string[])} AND NOT is_demo AND NOT (destroy_requested_at IS NOT NULL AND provisioned_at IS NULL) AND provision_at < ${expiresAt} AND expires_at > ${provisionAt}`;
      if (n >= maxConcurrent) {
        throw new HttpError(409, 'capacity_unavailable',
          `capacity reached: ${n} event(s) already overlap this window (max ${maxConcurrent})`,
          { overlapping: n, max: maxConcurrent });
      }
      const [taken] = await tx`SELECT 1 FROM events WHERE slug = ${b.slug} AND state <> 'destroyed'`;
      if (taken) throw new HttpError(409, 'slug_taken', `slug "${b.slug}" is in use`);
      const [row] = await tx`
        INSERT INTO events (short_id, owner_id, name, description, slug, timezone, starts_at, ends_at,
          preflight_seconds, post_event_seconds, provision_at, expires_at, expected_devices,
          map_center_lat, map_center_lon, map_zoom, state, template_blueprint, template_name, expected_interval_seconds)
        VALUES (${shortId()}, ${user.id}, ${b.name}, ${b.description}, ${b.slug}, ${b.timezone}, ${b.startsAt}, ${b.endsAt},
          ${preflight}, ${postEvent}, ${provisionAt}, ${expiresAt}, ${b.expectedDevices},
          ${mapCenter.lat}, ${mapCenter.lon}, ${mapCenter.zoom}, 'scheduled',
          ${template ? tx.json(template.blueprint as any) : null}, ${template?.name ?? null}, ${b.expectedIntervalSeconds ?? null})
        RETURNING *`;
      await tx`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'event.created', ${row.id}, ${tx.json({ slug: b.slug })})`;
      return row;
    }); } catch (e) {
      // Full: suggest the next windows of the same shape that would be admitted (S25), and the waiting list.
      if (e instanceof HttpError && (e.code === 'capacity_unavailable' || (e.code === 'beta_limit' && e.extra.limit === 'events_per_account'))) {
        const [q] = await ctx.sql`SELECT event_quota FROM users WHERE id = ${user.id}`;
        e.extra.alternatives = await suggestAlternatives(ctx, user.id, q?.event_quota ?? ctx.cfg.beta.maxOverlappingEventsPerAccount, b.startsAt, b.endsAt, preflight).catch(() => []);
        e.extra.waitlist = { href: '/api/waitlist', note: 'join the waiting list to be emailed when this window becomes available' };
      }
      throw e;
    }
    // Reservation confirmation (S25) and any waiting-list offer it fulfils.
    await ctx.sql`UPDATE waitlist SET status = 'fulfilled' WHERE user_id = ${user.id} AND status IN ('waiting', 'offered') AND starts_at < ${b.endsAt} AND ends_at > ${b.startsAt}`;
    await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: user.email, subject: `Conspectus reservation confirmed: ${ev.name}`,
      text: `Your research event "${ev.name}" is reserved.\n\nLive operation: ${ev.starts_at.toISOString()} – ${ev.ends_at.toISOString()} (UTC; event time zone ${ev.timezone})\nIsolated environment: ${ev.provision_at.toISOString()} – ${ev.expires_at.toISOString()}, then destroyed with a deletion receipt.\nReserved ingestion: ${reservedPer10s(ev.expected_devices, ev.expected_interval_seconds)} messages per 10 s.\n\nManage or cancel it at ${ctx.cfg.publicBaseUrl}/app/events/${ev.id}` }).catch(() => {});
    await wake();
    reply.code(201);
    return { event: eventDto(ctx, ev) };
  });

  /**
   * Capacity check for the creation wizard (S23): would this window be admitted right now? The same
   * rules as POST /api/events (platform overlap, the account's overlapping-event limit); nothing is reserved.
   */
  app.get('/api/events/capacity-check', async (req) => {
    const user = await requireUser(ctx, req);
    const q = parseBody(z.object({ startsAt: z.coerce.date(), endsAt: z.coerce.date(), preflightDays: z.coerce.number().int().min(0).max(7).default(7) }), req.query);
    const { provisionAt, expiresAt } = computeWindows(q.startsAt, q.endsAt, q.preflightDays * 86400, DEFAULT_POST_EVENT_SECONDS);
    const platform = await getPlatformSettings(ctx);
    const max = effectiveMaxConcurrent(ctx, platform);
    const [{ n }] = await ctx.sql`SELECT count(*)::int AS n FROM events WHERE state IN ${ctx.sql(CAPACITY_STATES as string[])} AND NOT is_demo AND NOT (destroy_requested_at IS NOT NULL AND provisioned_at IS NULL) AND provision_at < ${expiresAt} AND expires_at > ${provisionAt}`;
    const [{ own }] = await ctx.sql`SELECT count(*)::int AS own FROM events WHERE owner_id = ${user.id} AND state IN ${ctx.sql(CAPACITY_STATES as string[])} AND NOT is_demo AND NOT (destroy_requested_at IS NOT NULL AND provisioned_at IS NULL) AND provision_at < ${expiresAt} AND expires_at > ${provisionAt}`;
    const [quota] = await ctx.sql`SELECT event_quota FROM users WHERE id = ${user.id}`;
    const accountLimit = quota?.event_quota ?? ctx.cfg.beta.maxOverlappingEventsPerAccount;
    const liveHours = (q.endsAt.getTime() - q.startsAt.getTime()) / 3600_000;
    const problems = [
      ...(platform.eventCreationPaused ? ['Event creation is paused by the platform operator.'] : []),
      ...(n >= max ? [`Platform capacity is full for this window (${n} of ${max} environments reserved).`] : []),
      ...(accountLimit > 0 && own >= accountLimit ? [`Your account already holds ${own} event(s) overlapping this window (limit ${accountLimit}).`] : []),
      ...(liveHours > ctx.cfg.beta.maxLiveSeconds / 3600 ? [`Events can run for at most ${ctx.cfg.beta.maxLiveSeconds / 3600} hours of live operation.`] : []),
      ...(q.endsAt <= q.startsAt ? ['The end must be after the start.'] : []),
    ];
    const alternatives = problems.length && q.endsAt > q.startsAt && liveHours <= ctx.cfg.beta.maxLiveSeconds / 3600
      ? await suggestAlternatives(ctx, user.id, accountLimit, q.startsAt, q.endsAt, q.preflightDays * 86400).catch(() => []) : [];
    return { available: problems.length === 0, problems, alternatives, window: { provisionAt, expiresAt }, platform: { reserved: n, max }, account: { overlapping: own, limit: accountLimit },
      reservedPer10s: reservedPer10s(Number((req.query as any).expectedDevices ?? 10), Number((req.query as any).expectedIntervalSeconds ?? 5)) };
  });

  app.get('/api/events', async (req) => {
    const user = await requireUser(ctx, req);
    // Own events and events shared with this account (ADR 0017).
    const rows = await ctx.sql`
      SELECT e.*, CASE WHEN e.owner_id = ${user.id} THEN 'owner' ELSE m.role END AS my_role
      FROM events e LEFT JOIN event_members m ON m.event_id = e.id AND m.email = ${user.email}
      WHERE e.owner_id = ${user.id} OR m.email IS NOT NULL ORDER BY e.created_at DESC LIMIT 200`;
    return { events: rows.map((e) => eventDto(ctx, e)), capacity: { maxConcurrentEvents: effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx)) }, limits: betaLimits(ctx) };
  });

  /** Event host "/" lands here (via /app/e/<slug>): the owner's most recent event with this slug. */
  app.get('/api/events/by-slug/:slug', async (req) => {
    const user = await requireUser(ctx, req);
    const { slug } = req.params as { slug: string };
    if (validateSlug(slug) !== null) throw new HttpError(404, 'not_found');
    const [ev] = await ctx.sql`
      SELECT e.id FROM events e LEFT JOIN event_members m ON m.event_id = e.id AND m.email = ${user.email}
      WHERE e.slug = ${slug} AND (e.owner_id = ${user.id} OR m.email IS NOT NULL) ORDER BY (e.state = 'destroyed'), e.created_at DESC LIMIT 1`;
    if (!ev) throw new HttpError(404, 'not_found');
    return { id: ev.id };
  });

  app.get('/api/events/:id', async (req) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'view');
    const [r] = await ctx.sql`SELECT receipt, issued_at FROM deletion_receipts WHERE event_id = ${ev.id}`;
    return { event: eventDto(ctx, ev, r ? { ...r.receipt, issuedAt: r.issued_at } : undefined) };
  });

  /** Cancels a reservation before its environment exists (S25); frees the capacity at once. */
  app.post('/api/events/:id/cancel', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'own');
    if (ev.state !== 'scheduled') throw new HttpError(409, 'not_cancellable', ev.state === 'destroyed' ? 'event already destroyed' : 'the environment already exists: use "Destroy this event now"');
    await ctx.sql`UPDATE events SET destroy_requested_at = COALESCE(destroy_requested_at, now()) WHERE id = ${ev.id}`;
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id) VALUES (${user.email}, 'event.reservation_cancelled', ${ev.id})`;
    await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: user.email, subject: `Conspectus reservation cancelled: ${ev.name}`, text: `Your reservation for "${ev.name}" (${ev.starts_at.toISOString()} – ${ev.ends_at.toISOString()} UTC) was cancelled. No environment was created.` }).catch(() => {});
    await wake();
    reply.code(202);
    return { ok: true };
  });

  app.post('/api/events/:id/destroy', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'own');
    const { confirmSlug } = parseBody(z.object({ confirmSlug: z.string() }), req.body);
    if (confirmSlug !== ev.slug) throw new HttpError(400, 'confirmation_mismatch', 'type the event slug to confirm destruction');
    if (['destroying', 'destroyed'].includes(ev.state)) throw new HttpError(409, 'already_destroyed', `event is already ${ev.state}`);
    await ctx.sql`UPDATE events SET destroy_requested_at = COALESCE(destroy_requested_at, now()) WHERE id = ${ev.id}`;
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id) VALUES (${user.email}, 'event.destroy_requested', ${ev.id})`;
    await ctx.eventDbs.drop(ev.id);
    await wake();
    reply.code(202);
    return { ok: true };
  });
}
