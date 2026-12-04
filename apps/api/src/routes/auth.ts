import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomToken, safeEqualHex, sha256, sixDigitCode } from '#shared/crypto.ts';
import { HttpError, parseBody, rateLimit, type Ctx } from '../context.ts';
import { isPlatformAdmin } from '#shared/platform.ts';
import { activeAppReview, getPlatformSettings } from '../platform.ts';

export const SESSION_COOKIE = 'cx_session';
const CODE_TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const SESSION_DAYS = 7;
/** iPhone app sessions (ADR 0040): a bearer token kept in the Keychain; longer-lived than a browser cookie. */
const APP_SESSION_DAYS = 30;
const PER_EMAIL = Number(process.env.AUTH_CODE_LIMIT_PER_EMAIL ?? 5);
const PER_IP = Number(process.env.AUTH_LIMIT_PER_IP ?? 30);

const emailSchema = z.string().trim().toLowerCase().email().max(254);

export interface User { id: string; email: string }

/**
 * The session token of a request: the browser cookie, or `Authorization: Bearer <token>` from the iPhone app.
 * Bearer tokens can't be sent by another site's page, so they need no CSRF protection.
 */
export function sessionToken(req: FastifyRequest): string | undefined {
  const cookie = req.cookies[SESSION_COOKIE];
  if (cookie) return cookie;
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization ?? '');
  return m?.[1];
}

export async function currentUser(ctx: Ctx, req: FastifyRequest): Promise<User | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const [row] = await ctx.sql`
    SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now() AND u.suspended_at IS NULL`;
  return row ? { id: row.id, email: row.email } : null;
}

export async function requireUser(ctx: Ctx, req: FastifyRequest): Promise<User> {
  const u = await currentUser(ctx, req);
  if (!u) throw new HttpError(401, 'unauthenticated', 'sign in required');
  return u;
}

export function registerAuth(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/auth/request-code', async (req, reply) => {
    const { email } = parseBody(z.object({ email: emailSchema }), req.body);
    if (!(await rateLimit(ctx.redis, `rl:code:ip:${req.ip}`, PER_IP, 900)) ||
        !(await rateLimit(ctx.redis, `rl:code:email:${sha256(email)}`, PER_EMAIL, 900))) {
      throw new HttpError(429, 'rate_limited', 'too many code requests; try again later');
    }
    // App Store review address (I4): signs in with its fixed code; no email is sent and no code is stored.
    if ((await activeAppReview(ctx))?.email === email) { reply.code(202); return { ok: true, expiresInMinutes: CODE_TTL_MIN }; }
    // Operator controls (ADR 0019). The response is the same either way (no account enumeration);
    // the email explains why no code was sent.
    const [existing] = await ctx.sql`SELECT id, suspended_at FROM users WHERE email = ${email}`;
    const notice = existing?.suspended_at ? 'This Conspectus account is suspended. Contact the platform operator if you think this is a mistake.'
      : !existing && !isPlatformAdmin(email) && (await getPlatformSettings(ctx)).registrationsPaused
        && !(await ctx.sql`SELECT 1 FROM event_members WHERE email = ${email} LIMIT 1`).length
        ? 'New sign-ups to Conspectus are paused at the moment. Please try again later.' : null;
    if (notice) {
      await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: email, subject: 'Conspectus sign-in', text: `${notice}\n\nIf you did not request this, ignore this email.` }).catch(() => {});
      reply.code(202);
      return { ok: true, expiresInMinutes: CODE_TTL_MIN };
    }
    const code = sixDigitCode();
    await ctx.sql`INSERT INTO login_codes (email, code_hash, expires_at)
      VALUES (${email}, ${sha256(`${email}:${code}`)}, now() + ${`${CODE_TTL_MIN} minutes`}::interval)`;
    await ctx.mailer.sendMail({
      from: ctx.cfg.mailFrom,
      to: email,
      subject: 'Your Conspectus sign-in code',
      text: `Your Conspectus sign-in code is ${code}. It expires in ${CODE_TTL_MIN} minutes and can be used once.\n\nIf you did not request this, ignore this email.`,
    });
    reply.code(202);
    return { ok: true, expiresInMinutes: CODE_TTL_MIN };
  });

  app.post('/api/auth/verify', async (req, reply: FastifyReply) => {
    const { email, code, client } = parseBody(z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/), client: z.enum(['web', 'app']).default('web') }), req.body);
    if (!(await rateLimit(ctx.redis, `rl:verify:ip:${req.ip}`, PER_IP * 2, 900))) throw new HttpError(429, 'rate_limited');
    const active = await activeAppReview(ctx);
    const review = active?.email === email ? active : null;
    if (review) {
      // Few guesses allowed for the fixed code (a million possibilities): 10 per 15 minutes from anywhere.
      if (!(await rateLimit(ctx.redis, 'rl:verify:app-review', 10, 900))) throw new HttpError(429, 'too_many_attempts', 'too many attempts; try again later');
      if (!safeEqualHex(sha256(`${email}:${code}`), sha256(`${email}:${review.code}`))) throw new HttpError(401, 'invalid_code', 'code is invalid or expired');
      return startSession(email, client, reply, true);
    }
    const [rec] = await ctx.sql`
      SELECT id, code_hash, attempts FROM login_codes
      WHERE email = ${email} AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`;
    if (!rec) throw new HttpError(401, 'invalid_code', 'code is invalid or expired');
    if (rec.attempts >= MAX_ATTEMPTS) throw new HttpError(429, 'too_many_attempts', 'request a new code');
    if (!safeEqualHex(rec.code_hash, sha256(`${email}:${code}`))) {
      await ctx.sql`UPDATE login_codes SET attempts = attempts + 1 WHERE id = ${rec.id}`;
      throw new HttpError(401, 'invalid_code', 'code is invalid or expired');
    }
    // Single use: consume atomically.
    const consumed = await ctx.sql`UPDATE login_codes SET consumed_at = now() WHERE id = ${rec.id} AND consumed_at IS NULL RETURNING id`;
    if (!consumed.length) throw new HttpError(401, 'invalid_code', 'code is invalid or expired');
    return startSession(email, client, reply, false);
  });

  async function startSession(email: string, client: 'web' | 'app', reply: FastifyReply, review: boolean) {
    const [user] = await ctx.sql`
      INSERT INTO users (email, last_login_at) VALUES (${email}, now())
      ON CONFLICT (email) DO UPDATE SET last_login_at = now() RETURNING id, email, suspended_at`;
    if (user.suspended_at) throw new HttpError(403, 'account_suspended', 'this account is suspended');
    if (review) await ctx.sql`INSERT INTO audit_log (actor, action, detail) VALUES (${email}, 'auth.app_review_sign_in', ${ctx.sql.json({ client } as any)})`;
    const token = randomToken(32);
    const days = client === 'app' ? APP_SESSION_DAYS : SESSION_DAYS;
    await ctx.sql`INSERT INTO sessions (token_hash, user_id, expires_at)
      VALUES (${sha256(token)}, ${user.id}, now() + ${`${days} days`}::interval)`;
    // The app keeps the token itself (Keychain) and sends it as a bearer token; no cookie.
    if (client === 'app') return { user: { id: user.id, email: user.email }, token, expiresInDays: days };
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', path: '/', secure: ctx.cfg.nodeEnv === 'production', maxAge: SESSION_DAYS * 86400,
    });
    return { user: { id: user.id, email: user.email } };
  }

  app.get('/api/auth/me', async (req) => { const user = await requireUser(ctx, req); return { user: { ...user, platformAdmin: isPlatformAdmin(user.email) } }; });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = sessionToken(req);
    if (token) await ctx.sql`DELETE FROM sessions WHERE token_hash = ${sha256(token)}`;
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
