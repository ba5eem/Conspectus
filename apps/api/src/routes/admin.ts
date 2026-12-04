import type { FastifyInstance, FastifyRequest } from 'fastify';
import { reservedPer10s } from '../capacity.ts';
import { z } from 'zod';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { isPlatformAdmin, platformSettingsSchema, statsToken } from '#shared/platform.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { effectiveMaxConcurrent, getPlatformSettings, setPlatformSettings } from '../platform.ts';
import { requireUser, type User } from './auth.ts';
import { minIntervalFor } from '#shared/tiers.ts';

/**
 * Platform administration (ADR 0019). Operators are listed in PLATFORM_ADMIN_EMAILS (configuration,
 * not a UI grant) and sign in like everyone else. They see operational metadata (states, counts,
 * sizes, rates, resource usage, audit and deletion status) but never research payloads,
 * credentials or event data: there is deliberately no route to read telemetry here.
 * Every action is a predefined, audited operation; this is not a Docker management interface.
 */
export interface Runtime { mqttClients(): number; wsConnections(): number; liveSubscribers(): number }

const ORCHESTRATOR = process.env.ORCHESTRATOR_URL ?? 'http://orchestrator:3001';

export function registerAdmin(app: FastifyInstance, ctx: Ctx, rt: Runtime): void {
  async function requireAdmin(req: FastifyRequest): Promise<User> {
    const user = await requireUser(ctx, req);
    if (!isPlatformAdmin(user.email)) throw new HttpError(404, 'not_found'); // admin surface is invisible to others
    return user;
  }
  const audit = (actor: string, action: string, eventId: string | null, detail: object) =>
    ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${actor}, ${action}, ${eventId}, ${ctx.sql.json(detail as any)})`;
  const wake = () => ctx.redis.publish('conspectus:orchestrator:wake', '1').catch(() => 0);

  /** Everything the overview needs, without touching research payloads. */
  app.get('/api/admin/overview', async (req) => {
    await requireAdmin(req);
    const settings = await getPlatformSettings(ctx);
    const events = await ctx.sql`
      SELECT e.id, e.slug, e.name, e.state, e.visibility, e.starts_at, e.ends_at, e.provision_at, e.expires_at, e.provision_ms, e.teardown_ms,
             e.last_error, e.attempts, e.destroy_requested_at, e.created_at, u.email AS owner,
             (SELECT count(*)::int FROM event_members m WHERE m.event_id = e.id) AS members
      FROM events e JOIN users u ON u.id = e.owner_id WHERE e.state <> 'destroyed' OR e.destroyed_at > now() - interval '7 days'
      ORDER BY e.provision_at`;
    const byState: Record<string, number> = {};
    for (const e of events) byState[e.state] = (byState[e.state] ?? 0) + 1;

    // Per live event: devices, reporting devices, backlog, jobs, DB size. Counts only.
    const live = await Promise.all(events.filter((e: any) => LIVE_STATES.includes(e.state)).map(async (e: any) => {
      try {
        const [full] = await ctx.sql`SELECT * FROM events WHERE id = ${e.id}`;
        const db = ctx.eventDbs.get(full);
        const [r] = await db`SELECT
          (SELECT count(*)::int FROM devices WHERE revoked_at IS NULL) AS devices,
          (SELECT count(*)::int FROM device_state WHERE received_at > now() - interval '5 minutes') AS reporting,
          (SELECT count(*)::int FROM telemetry_raw WHERE processed_at IS NULL) AS backlog,
          (SELECT count(*)::int FROM telemetry_raw) AS messages,
          (SELECT count(*)::int FROM analytics_runs WHERE status IN ('pending','running')) +
          (SELECT count(*)::int FROM reports WHERE status IN ('pending','running')) +
          (SELECT count(*)::int FROM archives WHERE status IN ('pending','running')) AS jobs,
          pg_database_size(current_database())::bigint AS db_bytes`;
        return { id: e.id, ...r, db_bytes: Number(r.db_bytes) };
      } catch (err) {
        return { id: e.id, error: (err as any)?.code ?? 'unavailable' };
      }
    }));
    const liveById = new Map(live.map((l) => [l.id, l]));
    const minute = Math.floor(Date.now() / 60_000);
    const keys = Array.from({ length: 60 }, (_, i) => minute - 59 + i);
    const [acc, rej] = await Promise.all([
      ctx.redis.mget(...keys.map((k) => `stats:ingest:acc:${k}`)), ctx.redis.mget(...keys.map((k) => `stats:ingest:rej:${k}`)),
    ]);
    const [{ control_bytes }] = await ctx.sql`SELECT pg_database_size(current_database())::bigint AS control_bytes`;
    const now = new Date();
    const maxConcurrent = effectiveMaxConcurrent(ctx, settings);
    const reserving = events.filter((e: any) => ['scheduled', 'provisioning', 'preflight', 'active', 'post_event', 'failed'].includes(e.state));
    const receipts = await ctx.sql`
      SELECT r.event_id, e.slug, r.issued_at, r.receipt->>'trigger' AS trigger, jsonb_array_length(coalesce(r.receipt->'steps', '[]')) AS steps
      FROM deletion_receipts r JOIN events e ON e.id = r.event_id ORDER BY r.issued_at DESC LIMIT 20`;
    const health = await platformHealth();
    const [fb] = await ctx.sql`SELECT count(*) FILTER (WHERE status = 'new')::int AS new, count(*)::int AS total FROM feedback`;
    return {
      generatedAt: now.toISOString(),
      settings, maxConcurrentEvents: maxConcurrent,
      appReviewEmail: ctx.cfg.appReview?.email ?? null, // the code itself is never returned
      events: events.map((e: any) => ({
        id: e.id, slug: e.slug, name: e.name, owner: e.owner, members: e.members, state: e.state, visibility: e.visibility,
        startsAt: e.starts_at, endsAt: e.ends_at, provisionAt: e.provision_at, expiresAt: e.expires_at, provisionMs: e.provision_ms, teardownMs: e.teardown_ms,
        lastError: e.last_error, attempts: e.attempts, destroyRequestedAt: e.destroy_requested_at, ...(liveById.get(e.id) ? { live: liveById.get(e.id) } : {}),
      })),
      byState,
      capacity: { max: maxConcurrent, inUseNow: reserving.filter((e: any) => new Date(e.provision_at) <= now && new Date(e.expires_at) > now).length, reservations: reserving.length },
      devices: {
        registered: live.reduce((a, l: any) => a + (l.devices ?? 0), 0),
        reportingLast5Min: live.reduce((a, l: any) => a + (l.reporting ?? 0), 0),
        connected: { mqtt: rt.mqttClients(), websocket: rt.wsConnections() }, dashboardSockets: rt.liveSubscribers(),
      },
      ingestion: { perMinute: keys.map((k, i) => ({ t: new Date(k * 60_000).toISOString(), accepted: Number(acc[i] ?? 0), rejected: Number(rej[i] ?? 0) })) },
      queue: { telemetryBacklog: live.reduce((a, l: any) => a + (l.backlog ?? 0), 0), jobs: live.reduce((a, l: any) => a + (l.jobs ?? 0), 0) },
      storage: { controlDbBytes: Number(control_bytes), eventDbBytes: live.reduce((a, l: any) => a + (l.db_bytes ?? 0), 0) },
      deletions: receipts.map((r: any) => ({ eventId: r.event_id, slug: r.slug, issuedAt: r.issued_at, trigger: r.trigger, verifiedSteps: r.steps })),
      health,
      feedback: fb,
    };
  });

  async function platformHealth() {
    const check = async (fn: () => Promise<unknown>) => { const t = Date.now(); try { await fn(); return { ok: true, ms: Date.now() - t }; } catch (e) { return { ok: false, error: (e as any)?.code ?? (e as Error).message?.slice(0, 80) }; } };
    const [database, cache, orchestrator] = await Promise.all([
      check(() => ctx.sql`SELECT 1`), check(() => ctx.redis.ping()),
      check(async () => { const r = await fetch(`${ORCHESTRATOR}/healthz`, { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); }),
    ]);
    const [last] = await ctx.sql`SELECT max(at) AS at FROM audit_log WHERE actor = 'orchestrator'`;
    return { database, cache, orchestrator, lastOrchestratorAction: last?.at ?? null };
  }

  /** Host and container resource usage, from the orchestrator's read-only stats endpoint. */
  app.get('/api/admin/resources', async (req) => {
    await requireAdmin(req);
    const r = await fetch(`${ORCHESTRATOR}/stats`, { headers: { authorization: `Bearer ${statsToken(ctx.cfg.masterKey)}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r || !r.ok) throw new HttpError(503, 'stats_unavailable', 'the orchestrator did not return resource statistics');
    const stats: any = await r.json();
    const slugs = new Map((await ctx.sql`SELECT id, slug FROM events WHERE state <> 'destroyed'`).map((e: any) => [e.id, e.slug]));
    for (const c of stats.containers) c.eventSlug = c.eventId ? slugs.get(c.eventId) ?? null : null;
    for (const v of stats.storage?.volumes ?? []) v.eventSlug = v.eventId ? slugs.get(v.eventId) ?? null : null;
    return stats;
  });

  /** Reservations and the waiting list (S25): schedule metadata only, never research data. */
  app.get('/api/admin/reservations', async (req) => {
    await requireAdmin(req);
    const events = await ctx.sql`SELECT e.id, e.name, e.slug, e.state, e.starts_at, e.ends_at, e.provision_at, e.expires_at, e.expected_devices, e.expected_interval_seconds, u.email AS owner
      FROM events e JOIN users u ON u.id = e.owner_id WHERE e.state IN ('scheduled', 'provisioning', 'preflight', 'active', 'post_event') AND NOT e.is_demo ORDER BY e.provision_at LIMIT 200`;
    const waitlist = await ctx.sql`SELECT w.id, w.starts_at, w.ends_at, w.status, w.created_at, w.offer_expires_at, u.email FROM waitlist w JOIN users u ON u.id = w.user_id
      WHERE w.status IN ('waiting', 'offered') ORDER BY w.created_at LIMIT 200`;
    return {
      reservations: events.map((e: any) => ({ id: e.id, name: e.name, slug: e.slug, state: e.state, owner: e.owner, startsAt: e.starts_at, endsAt: e.ends_at, provisionAt: e.provision_at, expiresAt: e.expires_at,
        expectedDevices: e.expected_devices, reservedPer10s: reservedPer10s(e.expected_devices, e.expected_interval_seconds) })),
      waitlist: waitlist.map((w: any) => ({ id: w.id, owner: w.email, startsAt: w.starts_at, endsAt: w.ends_at, status: w.status, createdAt: w.created_at, offerExpiresAt: w.offer_expires_at })),
    };
  });
  app.get('/api/admin/audit', async (req) => {
    await requireAdmin(req);
    const q = req.query as { action?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 200) || 200, 1), 1000);
    const action = q.action && /^[a-z_.]{1,64}$/.test(q.action) ? `${q.action}%` : '%';
    const rows = await ctx.sql`
      SELECT a.at, a.actor, a.action, a.event_id, e.slug, a.detail FROM audit_log a LEFT JOIN events e ON e.id = a.event_id
      WHERE a.action LIKE ${action} ORDER BY a.at DESC, a.id DESC LIMIT ${limit}`;
    return { entries: rows.map((r: any) => ({ at: r.at, actor: r.actor, action: r.action, eventId: r.event_id, slug: r.slug, detail: r.detail })) };
  });

  app.get('/api/admin/settings', async (req) => { await requireAdmin(req); return { settings: await getPlatformSettings(ctx), configMaxConcurrentEvents: ctx.cfg.maxConcurrentEvents }; });
  app.put('/api/admin/settings', async (req) => {
    const admin = await requireAdmin(req);
    const patch = parseBody(platformSettingsSchema.partial(), req.body);
    const before = await getPlatformSettings(ctx);
    const settings = await setPlatformSettings(ctx, patch, admin.email);
    await audit(admin.email, 'admin.settings_changed', null, { changes: patch, before: Object.fromEntries(Object.keys(patch).map((k) => [k, (before as any)[k]])) });
    return { settings };
  });

  // ---- Accounts ----
  app.get('/api/admin/users', async (req) => {
    await requireAdmin(req);
    const q = String((req.query as { q?: string }).q ?? '').toLowerCase().slice(0, 100);
    const rows = await ctx.sql`
      SELECT u.id, u.email, u.created_at, u.last_login_at, u.suspended_at, u.suspended_reason, u.event_quota,
             (SELECT count(*)::int FROM events e WHERE e.owner_id = u.id AND e.state <> 'destroyed') AS events
      FROM users u WHERE ${q} = '' OR u.email LIKE ${'%' + q.replace(/[%_\\]/g, '') + '%'} ORDER BY u.created_at DESC LIMIT 200`;
    return { users: rows.map((u: any) => ({ id: u.id, email: u.email, createdAt: u.created_at, lastLoginAt: u.last_login_at, suspendedAt: u.suspended_at, suspendedReason: u.suspended_reason, events: u.events, eventQuota: u.event_quota, platformAdmin: isPlatformAdmin(u.email) })) };
  });
  const userId = (req: FastifyRequest) => { const { uid } = req.params as { uid: string }; if (!UUID_RE.test(uid)) throw new HttpError(404, 'not_found'); return uid; };
  app.post('/api/admin/users/:uid/suspend', async (req) => {
    const admin = await requireAdmin(req);
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [u] = await ctx.sql`SELECT id, email FROM users WHERE id = ${userId(req)}`;
    if (!u) throw new HttpError(404, 'not_found');
    if (isPlatformAdmin(u.email)) throw new HttpError(400, 'cannot_suspend_admin', 'platform administrators are managed in configuration');
    await ctx.sql`UPDATE users SET suspended_at = now(), suspended_reason = ${reason} WHERE id = ${u.id}`;
    const ended = await ctx.sql`DELETE FROM sessions WHERE user_id = ${u.id} RETURNING 1`;
    await audit(admin.email, 'admin.user_suspended', null, { email: u.email, reason, sessionsEnded: ended.length });
    return { ok: true, sessionsEnded: ended.length };
  });
  /** Per-account quota override (S20): overlapping provisioned events allowed; null = beta default. */
  app.put('/api/admin/users/:uid/quota', async (req) => {
    const admin = await requireAdmin(req);
    const { eventQuota } = parseBody(z.object({ eventQuota: z.number().int().min(0).max(20).nullable() }), req.body);
    const [u] = await ctx.sql`UPDATE users SET event_quota = ${eventQuota} WHERE id = ${userId(req)} RETURNING email`;
    if (!u) throw new HttpError(404, 'not_found');
    await audit(admin.email, 'admin.user_quota_changed', null, { email: u.email, eventQuota });
    return { ok: true, eventQuota };
  });
  app.post('/api/admin/users/:uid/unsuspend', async (req) => {
    const admin = await requireAdmin(req);
    const [u] = await ctx.sql`UPDATE users SET suspended_at = NULL, suspended_reason = NULL WHERE id = ${userId(req)} RETURNING email`;
    if (!u) throw new HttpError(404, 'not_found');
    await audit(admin.email, 'admin.user_unsuspended', null, { email: u.email });
    return { ok: true };
  });

  // ---- Event operations (predefined only) ----
  const eventId = (req: FastifyRequest) => { const { id } = req.params as { id: string }; if (!UUID_RE.test(id)) throw new HttpError(404, 'not_found'); return id; };
  app.post('/api/admin/events/:id/retry-provisioning', async (req) => {
    const admin = await requireAdmin(req);
    const [e] = await ctx.sql`UPDATE events SET state = 'scheduled', state_changed_at = now(), attempts = 0, lease_until = NULL, last_error = NULL
      WHERE id = ${eventId(req)} AND state = 'failed' AND ends_at > now() AND destroy_requested_at IS NULL RETURNING id, slug`;
    if (!e) throw new HttpError(409, 'not_retryable', 'only failed events whose window has not ended can be re-provisioned');
    await audit(admin.email, 'admin.retry_provisioning', e.id, { slug: e.slug });
    await wake();
    return { ok: true };
  });
  /** Product tier of one event (ADR 0034). There are no paid tiers (ADR 0042). */
  app.put('/api/admin/events/:id/tier', async (req) => {
    const admin = await requireAdmin(req);
    const { tier } = parseBody(z.object({ tier: z.enum(['free', 'internal']) }), req.body);
    const [e] = await ctx.sql`UPDATE events e SET tier = ${tier} FROM events old WHERE e.id = old.id AND e.id = ${eventId(req)} AND NOT e.is_demo
      AND e.state <> 'destroyed' RETURNING e.id, e.slug, old.tier AS before`;
    if (!e) throw new HttpError(404, 'not_found', 'no such event (demo events always use the demo tier)');
    await audit(admin.email, 'admin.event_tier_changed', e.id, { slug: e.slug, from: e.before, to: tier });
    return { ok: true, tier, minReportIntervalSeconds: minIntervalFor(tier) };
  });
  app.post('/api/admin/events/:id/retry-destruction', async (req) => {
    const admin = await requireAdmin(req);
    const [e] = await ctx.sql`UPDATE events SET lease_until = NULL, attempts = 0 WHERE id = ${eventId(req)} AND state = 'destroying' RETURNING id, slug, last_error`;
    if (!e) throw new HttpError(409, 'not_retryable', 'only events that are being destroyed can be retried');
    await audit(admin.email, 'admin.retry_destruction', e.id, { slug: e.slug, lastError: e.last_error });
    await wake();
    return { ok: true };
  });
  /** Cancel a reservation / stop an abusive event: requests destruction like the owner would. */
  app.post('/api/admin/events/:id/destroy', async (req, reply) => {
    const admin = await requireAdmin(req);
    const { reason } = parseBody(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const [e] = await ctx.sql`UPDATE events SET destroy_requested_at = COALESCE(destroy_requested_at, now())
      WHERE id = ${eventId(req)} AND state NOT IN ('destroying', 'destroyed') RETURNING id, slug, name, owner_id`;
    if (!e) throw new HttpError(409, 'already_destroyed', 'the event is already being destroyed');
    await audit(admin.email, 'admin.event_destroy_requested', e.id, { slug: e.slug, reason });
    const [owner] = await ctx.sql`SELECT email FROM users WHERE id = ${e.owner_id}`;
    if (owner) await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: owner.email, subject: `Your event "${e.name}" is being removed`, text: `The platform operator is removing your event "${e.name}" (${e.slug}).\n\nReason: ${reason}\n\nA deletion receipt will be available in your dashboard.` }).catch(() => {});
    await ctx.eventDbs.drop(e.id);
    await wake();
    reply.code(202);
    return { ok: true };
  });
}
