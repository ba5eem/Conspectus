import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { SESSION_COOKIE, requireUser } from './auth.ts';
import { stopSharesFor } from './location.ts';

/** Event states that still hold (or will hold) resources the owner is responsible for. */
const OPEN_STATES = ['scheduled', 'provisioning', 'preflight', 'active', 'post_event', 'destroying'];

/**
 * Account self-service (I1, ADR 0040). Deleting an account is available on the website and in the iPhone app
 * (App Store guideline 5.1.1(v)). The person retypes their email to confirm. Owners must first cancel or
 * delete events that are still scheduled or running, so no live research environment is left without an owner.
 */
export function registerAccount(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/account/delete', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const { email } = parseBody(z.object({ email: z.string().trim().toLowerCase().max(254) }), req.body);
    if (email !== user.email) throw new HttpError(400, 'confirmation_mismatch', 'type your email address exactly to confirm');
    const open = await ctx.sql`SELECT id, name FROM events WHERE owner_id = ${user.id} AND state IN ${ctx.sql(OPEN_STATES)} ORDER BY created_at`;
    if (open.length) {
      throw new HttpError(409, 'owns_open_events', 'cancel or delete your scheduled and running events first',
        { events: open.map((e: any) => ({ id: e.id, name: e.name })) });
    }
    await stopSharesFor(ctx, user.id);
    const mode = await ctx.sql.begin(async (tx) => {
      // The audit log stays (security record) but no longer names the person.
      await tx`UPDATE audit_log SET actor = ${`user:${user.id}`} WHERE actor = ${user.email}`;
      await tx`UPDATE audit_log SET detail = jsonb_set(detail, '{email}', '"(deleted account)"') WHERE detail->>'email' = ${user.email}`;
      await tx`DELETE FROM event_members WHERE email = ${user.email}`;
      await tx`DELETE FROM location_shares WHERE user_id = ${user.id}`;
      await tx`DELETE FROM login_codes WHERE email = ${user.email}`;
      const [{ history }] = await tx`SELECT (EXISTS (SELECT 1 FROM events WHERE owner_id = ${user.id})
        OR EXISTS (SELECT 1 FROM deletion_receipts WHERE owner_id = ${user.id})) AS history`;
      if (!history) {
        await tx`DELETE FROM users WHERE id = ${user.id}`; // cascades: sessions, templates, waiting list; feedback keeps no link
        return 'deleted';
      }
      await tx`DELETE FROM sessions WHERE user_id = ${user.id}`;
      await tx`DELETE FROM event_templates WHERE owner_id = ${user.id}`;
      await tx`DELETE FROM waitlist WHERE user_id = ${user.id}`;
      await tx`UPDATE feedback SET user_id = NULL WHERE user_id = ${user.id}`;
      await tx`UPDATE users SET email = ${`deleted-${user.id}@deleted.invalid`}, deleted_at = now(), last_login_at = NULL,
        suspended_at = now(), suspended_reason = 'account deleted by its owner' WHERE id = ${user.id}`;
      return 'anonymized';
    });
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${`user:${user.id}`}, 'account.deleted', NULL, ${ctx.sql.json({ mode })})`;
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true, mode };
  });
}
