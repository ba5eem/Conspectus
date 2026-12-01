import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomToken, safeEqualHex, sha256, sixDigitCode } from '#shared/crypto.ts';
import { HttpError, parseBody, rateLimit, type Ctx } from '../context.ts';

export const SESSION_COOKIE = 'cx_session';
const CODE_TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
const SESSION_DAYS = 7;
const PER_EMAIL = Number(process.env.AUTH_CODE_LIMIT_PER_EMAIL ?? 5);
const PER_IP = Number(process.env.AUTH_LIMIT_PER_IP ?? 30);

const emailSchema = z.string().trim().toLowerCase().email().max(254);

export interface User { id: string; email: string }

export async function currentUser(ctx: Ctx, req: FastifyRequest): Promise<User | null> {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const [row] = await ctx.sql`
    SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${sha256(token)} AND s.expires_at > now()`;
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
    const { email, code } = parseBody(z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/) }), req.body);
    if (!(await rateLimit(ctx.redis, `rl:verify:ip:${req.ip}`, PER_IP * 2, 900))) throw new HttpError(429, 'rate_limited');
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
    const [user] = await ctx.sql`
      INSERT INTO users (email, last_login_at) VALUES (${email}, now())
      ON CONFLICT (email) DO UPDATE SET last_login_at = now() RETURNING id, email`;
    const token = randomToken(32);
    await ctx.sql`INSERT INTO sessions (token_hash, user_id, expires_at)
      VALUES (${sha256(token)}, ${user.id}, now() + ${`${SESSION_DAYS} days`}::interval)`;
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', path: '/', secure: ctx.cfg.nodeEnv === 'production', maxAge: SESSION_DAYS * 86400,
    });
    return { user: { id: user.id, email: user.email } };
  });

  app.get('/api/auth/me', async (req) => ({ user: await requireUser(ctx, req) }));

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await ctx.sql`DELETE FROM sessions WHERE token_hash = ${sha256(token)}`;
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
