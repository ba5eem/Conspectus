import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { SESSION_COOKIE, requireUser } from './auth.ts';
import { createHash } from 'node:crypto';
import { stopSharesFor } from './location.ts';

/**
 * Attribution after account deletion (#78, ADR 0044). Records the team keeps (annotations, acknowledgements,
 * requested analyses, reports and archives, map features, enrollment tokens, simulations, shared-location
 * devices) stay readable, but name a stable pseudonym instead of the person: the same deleted person is still
 * one author within an event, and nothing leads back to them.
 */
export const pseudonymFor = (userId: string) => `Deleted participant ${createHash('sha256').update(`conspectus:${userId}`).digest('hex').slice(0, 6)}`;
const ATTRIBUTION: [table: string, column: string][] = [
  ['annotations', 'created_by'], ['analytics_runs', 'requested_by'], ['reports', 'requested_by'], ['archives', 'requested_by'],
  ['alerts', 'acknowledged_by'], ['enrollment_tokens', 'created_by'], ['simulations', 'created_by'], ['map_features', 'created_by'],
];
const HOLDS_DATA = ['preflight', 'active', 'post_event'];

/** Replaces the person's email with their pseudonym in the event databases they worked in. */
async function pseudonymizeEventRecords(ctx: Ctx, user: { id: string; email: string }, eventIds: string[]): Promise<{ events: number; failed: string[] }> {
  const alias = pseudonymFor(user.id);
  let events = 0;
  const failed: string[] = [];
  for (const id of eventIds) {
    const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${id}`;
    if (!ev || !HOLDS_DATA.includes(ev.state)) continue; // destroyed: nothing left to rewrite
    try {
      const db = ctx.eventDbs.get(ev);
      await db.begin(async (tx: any) => {
        for (const [table, column] of ATTRIBUTION) await tx`UPDATE ${tx(table)} SET ${tx(column)} = ${alias} WHERE ${tx(column)} = ${user.email}`;
      });
      events++;
    } catch {
      failed.push(id);
    }
  }
  return { events, failed };
}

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
    // Events the person worked in that still hold data: as a team member, or as the sharer of a location.
    const worked = (await ctx.sql`
      SELECT event_id FROM event_members WHERE email = ${user.email}
      UNION SELECT event_id FROM location_shares WHERE user_id = ${user.id}
      UNION SELECT id FROM events WHERE owner_id = ${user.id}`).map((r: any) => r.event_id);
    const rewritten = await pseudonymizeEventRecords(ctx, user, worked);
    const alias = pseudonymFor(user.id);
    // Shared-location devices keep their readings but take the pseudonym as their name (the name was the person's choice).
    for (const s of await ctx.sql`SELECT s.event_id, s.device_key FROM location_shares s JOIN events e ON e.id = s.event_id WHERE s.user_id = ${user.id} AND e.state IN ${ctx.sql(HOLDS_DATA)}`) {
      const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${s.event_id}`;
      await ctx.eventDbs.get(ev)`UPDATE devices SET name = ${alias} WHERE device_key = ${s.device_key}`.catch(() => {});
    }
    const mode = await ctx.sql.begin(async (tx) => {
      // The audit log stays (security record) but no longer names the person.
      await tx`UPDATE audit_log SET actor = ${`user:${user.id}`} WHERE actor = ${user.email}`;
      await tx`UPDATE event_members SET invited_by = ${alias} WHERE invited_by = ${user.email}`;
      await tx`UPDATE audit_log SET detail = jsonb_set(detail, '{email}', '"(deleted account)"') WHERE detail->>'email' = ${user.email}`;
      await tx`DELETE FROM event_members WHERE email = ${user.email}`;
      // Kept without the person: the row is what keeps a participant's phone off public pages (#56).
      await tx`UPDATE location_shares SET user_id = NULL, name = ${alias}, stopped_at = COALESCE(stopped_at, now()) WHERE user_id = ${user.id}`;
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
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${`user:${user.id}`}, 'account.deleted', NULL, ${ctx.sql.json({ mode, eventsPseudonymized: rewritten.events, eventsUnreachable: rewritten.failed.length })})`;
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true, mode };
  });
}
