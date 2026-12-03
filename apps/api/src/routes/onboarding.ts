import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomToken, sha256 } from '#shared/crypto.ts';
import { deviceOpenApi } from '#shared/openapi.ts';
import { HttpError, UUID_RE, parseBody, rateLimit, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { authenticateDevice, resolveLiveEvent } from '../ingest-core.ts';
import { eventBaseUrl } from '../hosts.ts';
import { requireUser } from './auth.ts';
import { createDevice, deviceSchema } from './research.ts';

/**
 * Device onboarding (S22, ADR 0028): restricted enrollment tokens and single-device provisioning
 * codes (for QR codes), a connectivity ping, per-device connection diagnostics and generated,
 * event-specific API documentation. Researchers connect devices without contacting the operator.
 */

export type ConnProtocol = 'rest' | 'ws' | 'mqtt' | 'lorawan' | 'ping' | 'enroll';
export type AuthFailure = 'missing_token' | 'unknown_token' | 'revoked_token' | 'not_live' | 'ip_not_allowed' | 'rate_limited';

const CONN_TTL = 8 * 24 * 3600; // longer than any event; keys are also purged at destruction (ev:<id>:*)

/** Records the outcome of a device connection attempt. Counts and times only, never payloads or tokens. */
export async function noteConnection(ctx: Ctx, eventId: string, deviceKey: string | null, protocol: ConnProtocol, failure?: AuthFailure, detail?: string): Promise<void> {
  try {
    const now = new Date().toISOString();
    if (deviceKey) {
      const k = `ev:${eventId}:conn:${deviceKey}`;
      const fields: Record<string, string> = failure
        ? { last_fail_at: now, last_fail_reason: failure, last_fail_protocol: protocol }
        : { [`${protocol}_last_ok`]: now, last_ok_at: now, last_ok_protocol: protocol };
      await ctx.redis.multi().hset(k, fields).expire(k, CONN_TTL).exec();
    }
    if (failure) {
      const k = `ev:${eventId}:authfail`;
      const entry = JSON.stringify({ at: now, protocol, reason: failure, ...(deviceKey ? { deviceId: deviceKey } : {}), ...(detail ? { detail: detail.slice(0, 120) } : {}) });
      await ctx.redis.multi().lpush(k, entry).ltrim(k, 0, 49).expire(k, CONN_TTL).exec();
    }
  } catch { /* diagnostics must never break ingestion */ }
}

/** Why a token was refused, without revealing anything to the caller (used only for the owner's diagnostics). */
export async function diagnoseToken(db: any, token: string): Promise<{ reason: AuthFailure; deviceKey: string | null }> {
  if (!token) return { reason: 'missing_token', deviceKey: null };
  const h = sha256(token);
  const [d] = await db`SELECT device_key, revoked_at, token_hash = ${h} AS current FROM devices WHERE token_hash = ${h} OR previous_token_hash = ${h} LIMIT 1`;
  if (d && (d.revoked_at || !d.current)) return { reason: 'revoked_token', deviceKey: d.device_key };
  return { reason: 'unknown_token', deviceKey: null };
}

const bearer = (req: FastifyRequest) => { const a = req.headers.authorization ?? ''; return a.startsWith('Bearer ') ? a.slice(7).trim() : ''; };
const newEnrollToken = (purpose: 'enrollment' | 'provisioning') => `${purpose === 'enrollment' ? 'cxe' : 'cxp'}_${randomToken(purpose === 'enrollment' ? 24 : 16)}`;

export function registerOnboarding(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const tokenDto = (t: any) => ({
    id: t.id, name: t.name, prefix: t.token_prefix, maxDevices: t.max_devices, used: t.used, expiresAt: t.expires_at,
    groupId: t.group_id, purpose: t.purpose, createdBy: t.created_by, revokedAt: t.revoked_at, createdAt: t.created_at,
    usable: !t.revoked_at && t.used < t.max_devices && new Date(t.expires_at).getTime() > Date.now(),
  });

  // ---- Enrollment tokens (owner and administrators) ----
  app.get('/api/events/:id/enrollment-tokens', async (req) => {
    const { db } = await scope(req, 'edit');
    return { tokens: (await db`SELECT * FROM enrollment_tokens ORDER BY created_at DESC LIMIT 100`).map(tokenDto) };
  });

  const createTokenSchema = z.object({
    name: z.string().trim().min(1).max(80),
    maxDevices: z.number().int().min(1).max(100),
    /** Lifetime in hours; never beyond the event's expiry. */
    expiresInHours: z.number().min(0.25).max(24 * 10).default(24),
    groupId: z.string().uuid().optional(),
  });
  async function insertToken(ev: any, db: any, user: { email: string }, b: z.output<typeof createTokenSchema>, purpose: 'enrollment' | 'provisioning') {
    const [{ n }] = await db`SELECT count(*)::int AS n FROM enrollment_tokens WHERE revoked_at IS NULL AND expires_at > now()`;
    if (n >= 20) throw new HttpError(409, 'too_many_tokens', 'at most 20 active enrollment tokens per event; revoke unused ones');
    if (b.groupId && !(await db`SELECT 1 FROM device_groups WHERE id = ${b.groupId}`).length) throw new HttpError(400, 'unknown_group', 'no such group');
    const token = newEnrollToken(purpose);
    const expires = new Date(Math.min(Date.now() + b.expiresInHours * 3600_000, new Date(ev.expires_at).getTime()));
    const [row] = await db`INSERT INTO enrollment_tokens (name, token_hash, token_prefix, max_devices, expires_at, group_id, purpose, created_by)
      VALUES (${b.name}, ${sha256(token)}, ${token.slice(0, 8)}, ${b.maxDevices}, ${expires}, ${b.groupId ?? null}, ${purpose}, ${user.email}) RETURNING *`;
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, ${`event.${purpose}_token_created`}, ${ev.id}, ${ctx.sql.json({ name: b.name, maxDevices: b.maxDevices, expiresAt: expires.toISOString() })})`;
    return { row, token };
  }

  app.post('/api/events/:id/enrollment-tokens', async (req, reply) => {
    const { user, ev, db } = await scope(req, 'edit');
    const { row, token } = await insertToken(ev, db, user, parseBody(createTokenSchema, req.body), 'enrollment');
    reply.code(201);
    return { token: tokenDto(row), secret: token, enrollUrl: `${eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug)}/api/v1/enroll`, note: 'Store this token now; it is shown only once.' };
  });

  app.post('/api/events/:id/enrollment-tokens/:tid/revoke', async (req) => {
    const { user, ev, db } = await scope(req, 'edit');
    const { tid } = req.params as { tid: string };
    if (!UUID_RE.test(tid)) throw new HttpError(404, 'not_found');
    const [row] = await db`UPDATE enrollment_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ${tid} RETURNING *`;
    if (!row) throw new HttpError(404, 'not_found');
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'event.enrollment_token_revoked', ${ev.id}, ${ctx.sql.json({ name: row.name })})`;
    return { token: tokenDto(row) };
  });

  /**
   * QR provisioning bundle: a single-device code valid for at most 1 hour, plus the event's public
   * endpoints. The QR never contains a long-lived device token; the device exchanges the code once.
   */
  app.post('/api/events/:id/provisioning-codes', async (req, reply) => {
    const { user, ev, db } = await scope(req, 'edit');
    const b = parseBody(z.object({ name: z.string().trim().min(1).max(80).default('QR provisioning'), groupId: z.string().uuid().optional(), expiresInMinutes: z.number().int().min(5).max(60).default(30) }), req.body ?? {});
    const { row, token } = await insertToken(ev, db, user, { name: b.name, maxDevices: 1, expiresInHours: b.expiresInMinutes / 60, groupId: b.groupId }, 'provisioning');
    const base = eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug);
    reply.code(201);
    return {
      token: tokenDto(row),
      payload: { v: 1, kind: 'conspectus-provisioning', event: ev.slug, enroll: `${base}/api/v1/enroll`, ingest: `${base}/api/v1/telemetry`, code: token, expires: row.expires_at },
    };
  });

  // ---- Self-enrollment (devices) ----
  const enrollSchema = deviceSchema.pick({ deviceId: true, name: true, description: true, latitude: true, longitude: true, expectedIntervalSeconds: true });
  app.post('/api/v1/ingest/:slug/enroll', { bodyLimit: 16 * 1024 }, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    // Per-IP limit before any lookup: enrollment is unauthenticated until the token is checked.
    if (!(await rateLimit(ctx.redis, `rl:enroll:ip:${req.ip}`, 30, 60))) throw new HttpError(429, 'rate_limited', 'too many enrollment attempts; retry in a minute', { retryAfterSeconds: 60 });
    const ev = await resolveLiveEvent(ctx, slug, req.ip);
    const token = bearer(req);
    if (!token) { await noteConnection(ctx, ev.id, null, 'enroll', 'missing_token'); throw new HttpError(401, 'unauthorized', 'missing enrollment bearer token'); }
    if (!(await rateLimit(ctx.redis, `rl:enroll:tok:${sha256(token).slice(0, 16)}`, 60, 60))) throw new HttpError(429, 'rate_limited', 'too many enrollment attempts for this token', { retryAfterSeconds: 60 });
    const db = ctx.eventDbs.get(ev, 'ingest');
    const b = parseBody(enrollSchema, req.body);
    const hash = sha256(token);
    const [t] = await db`SELECT * FROM enrollment_tokens WHERE token_hash = ${hash}`;
    const refuse = async (status: number, code: string, message: string) => { await noteConnection(ctx, ev.id, null, 'enroll', 'unknown_token', code); throw new HttpError(status, code, message); };
    if (!t) return refuse(401, 'unauthorized', 'invalid enrollment token');
    if (t.revoked_at) return refuse(401, 'token_revoked', 'this enrollment token was revoked');
    if (new Date(t.expires_at).getTime() <= Date.now()) return refuse(401, 'token_expired', 'this enrollment token has expired');
    const created = await createDevice(ctx, db, { ...b, devEui: undefined } as any, {
      enrolledVia: t.id, groupId: t.group_id,
      beforeInsert: async (tx) => {
        const [u] = await tx`UPDATE enrollment_tokens SET used = used + 1 WHERE id = ${t.id} AND used < max_devices AND revoked_at IS NULL AND expires_at > now() RETURNING used`;
        if (!u) throw new HttpError(409, 'token_exhausted', 'this enrollment token has no device registrations left');
      },
    });
    await noteConnection(ctx, ev.id, created.deviceId, 'enroll');
    reply.code(201);
    const base = eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug);
    return { device_id: created.deviceId, token: created.token, ingest_url: `${base}/api/v1/telemetry`, websocket_url: `${base.replace(/^http/, 'ws')}/api/v1/ws`, note: 'Store this device token; it is shown only once.' };
  });

  // ---- Connectivity test: authenticates and reports, stores nothing ----
  app.get('/api/v1/ingest/:slug/ping', async (req) => {
    const { slug } = req.params as { slug: string };
    const ev = await resolveLiveEvent(ctx, slug, req.ip);
    const token = bearer(req);
    const db = ctx.eventDbs.get(ev, 'ingest');
    const device = await authenticateDevice(db, token);
    if (!device) {
      const why = await diagnoseToken(db, token);
      await noteConnection(ctx, ev.id, why.deviceKey, 'ping', why.reason);
      throw new HttpError(401, 'unauthorized', why.reason === 'missing_token' ? 'missing device bearer token' : 'invalid or revoked device token');
    }
    await noteConnection(ctx, ev.id, device.device_key, 'ping');
    return { ok: true, device_id: device.device_key, event: ev.slug, event_state: ev.state, server_time: new Date().toISOString(), accepts_measurements_from: ev.provision_at, accepts_measurements_until: ev.ends_at };
  });

  // ---- Connection diagnostics for researchers ----
  app.get('/api/events/:id/devices/:deviceId/connectivity', async (req) => {
    const { ev, db } = await scope(req, 'edit');
    const { deviceId } = req.params as { deviceId: string };
    const [d] = await db`SELECT d.id, d.device_key, d.revoked_at, d.created_at, d.enrolled_via, s.measured_at, s.received_at, s.message_count, s.late_count
      FROM devices d LEFT JOIN device_state s ON s.device_id = d.id WHERE d.device_key = ${deviceId}`;
    if (!d) throw new HttpError(404, 'not_found');
    const rejected = await db`SELECT received_at, errors FROM telemetry_rejected WHERE device_id = ${d.id} ORDER BY id DESC LIMIT 5`;
    const [lastAccepted] = await db`SELECT message_id, measured_at, received_at FROM telemetry_raw WHERE device_id = ${d.id} ORDER BY received_at DESC, id DESC LIMIT 1`;
    const [rate] = await db`SELECT count(*)::int AS n FROM telemetry_raw WHERE device_id = ${d.id} AND received_at > now() - interval '10 minutes'`;
    const conn = await ctx.redis.hgetall(`ev:${ev.id}:conn:${d.device_key}`);
    const protocols = Object.fromEntries(['rest', 'ws', 'mqtt', 'lorawan', 'ping', 'enroll'].map((p) => [p, conn[`${p}_last_ok`] ?? null]));
    const lastFailure = conn.last_fail_at ? { at: conn.last_fail_at, reason: conn.last_fail_reason, protocol: conn.last_fail_protocol } : null;
    const hints: string[] = [];
    if (d.revoked_at) hints.push('This device is revoked: its token no longer works. Register or rotate to get a new token.');
    if (!lastAccepted && !conn.last_ok_at) hints.push('No successful connection yet. Use GET /api/v1/ping with the device token to test authentication without sending data.');
    if (lastFailure?.reason === 'revoked_token') hints.push('The device is using a revoked or rotated token. Update the firmware with the current token.');
    if (rejected.length) hints.push('Recent messages were rejected: see the validation errors below (schema, timestamp window, or device_id mismatch).');
    if (lastAccepted && Date.now() - new Date(lastAccepted.received_at).getTime() > 10 * 60_000) hints.push('No accepted data in the last 10 minutes.');
    return {
      deviceId: d.device_key, revoked: !!d.revoked_at, enrolled: !!d.enrolled_via, registeredAt: d.created_at,
      lastAccepted: lastAccepted ? { messageId: lastAccepted.message_id, measuredAt: lastAccepted.measured_at, receivedAt: lastAccepted.received_at } : null,
      messagesLast10Min: rate.n, messageCount: Number(d.message_count ?? 0), lateCount: Number(d.late_count ?? 0),
      lastSuccessByProtocol: protocols, lastFailure,
      recentRejected: rejected.map((r: any) => ({ receivedAt: r.received_at, errors: r.errors })),
      hints,
    };
  });

  /** Recent refused connection attempts for the event (tokens that matched no device, revoked tokens). */
  app.get('/api/events/:id/connectivity', async (req) => {
    const { ev } = await scope(req, 'edit');
    const raw = await ctx.redis.lrange(`ev:${ev.id}:authfail`, 0, 49);
    return { recentAuthFailures: raw.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean) };
  });

  // ---- Generated API documentation ----
  app.get('/api/v1/openapi.json', async () => deviceOpenApi({ serverUrl: `${eventBaseUrl(ctx.cfg.publicBaseUrl, 'your-event')}`, slugExample: 'your-event' }));
  app.get('/api/v1/ingest/:slug/openapi.json', async (req) => {
    const { slug } = req.params as { slug: string };
    const ev = await resolveLiveEvent(ctx, slug, req.ip).catch(() => null);
    if (!ev) throw new HttpError(404, 'event_not_found');
    // Public (device-facing): endpoints only. The event's field names are private configuration and
    // appear only in the authenticated /api/events/:id/openapi.json.
    return deviceOpenApi({ serverUrl: eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug), slugExample: ev.slug });
  });
  app.get('/api/events/:id/openapi.json', async (req) => {
    const { ev, db } = await scope(req, 'view');
    const schema = (await db`SELECT definition FROM schema_versions ORDER BY version DESC LIMIT 1`)[0]?.definition ?? null;
    return deviceOpenApi({ serverUrl: eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug), slugExample: ev.slug, schema });
  });
}
