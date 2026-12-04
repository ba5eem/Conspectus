import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';
import { stopSharesFor } from './location.ts';

/**
 * Event team (ADR 0017): the owner invites collaborators by email as event administrator or
 * observer, changes roles and revokes access at any time. Administrators can see the team.
 * Every change is written to the audit log.
 */
const MAX_MEMBERS = 50;
const ROLES = ['admin', 'observer'] as const;
const emailSchema = z.string().trim().toLowerCase().email().max(254);
const ROLE_LABEL = { admin: 'event administrator', observer: 'event observer' } as const;

function memberEmail(req: FastifyRequest): string {
  const r = emailSchema.safeParse(decodeURIComponent((req.params as { email: string }).email));
  if (!r.success) throw new HttpError(404, 'not_found');
  return r.data;
}

export function registerMembers(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need) {
    const user = await requireUser(ctx, req);
    return { user, ...(await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need)) };
  }
  const audit = (actor: string, action: string, eventId: string, detail: object) =>
    ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${actor}, ${action}, ${eventId}, ${ctx.sql.json(detail as any)})`;

  app.get('/api/events/:id/members', async (req) => {
    const { ev } = await scope(req, 'edit');
    const [owner] = await ctx.sql`SELECT email FROM users WHERE id = ${ev.owner_id}`;
    const rows = await ctx.sql`
      SELECT m.email, m.role, m.invited_by, m.invited_at, m.updated_at, u.last_login_at
      FROM event_members m LEFT JOIN users u ON u.email = m.email WHERE m.event_id = ${ev.id} ORDER BY m.invited_at`;
    return {
      owner: owner?.email ?? null,
      members: rows.map((r: any) => ({ email: r.email, role: r.role, invitedBy: r.invited_by, invitedAt: r.invited_at, updatedAt: r.updated_at, hasSignedIn: !!r.last_login_at })),
    };
  });

  app.post('/api/events/:id/members', async (req, reply) => {
    const { user, ev } = await scope(req, 'own');
    const b = parseBody(z.object({ email: emailSchema, role: z.enum(ROLES) }), req.body);
    if (b.email === user.email) throw new HttpError(400, 'invalid_member', 'you already own this event');
    if (['destroying', 'destroyed'].includes(ev.state)) throw new HttpError(409, 'event_destroyed', 'the event is being or has been destroyed');
    const [{ n }] = await ctx.sql`SELECT count(*)::int AS n FROM event_members WHERE event_id = ${ev.id}`;
    const [existing] = await ctx.sql`SELECT role FROM event_members WHERE event_id = ${ev.id} AND email = ${b.email}`;
    if (!existing && n >= MAX_MEMBERS) throw new HttpError(409, 'too_many_members', `at most ${MAX_MEMBERS} collaborators per event`);
    await ctx.sql`
      INSERT INTO event_members (event_id, email, role, invited_by) VALUES (${ev.id}, ${b.email}, ${b.role}, ${user.email})
      ON CONFLICT (event_id, email) DO UPDATE SET role = EXCLUDED.role, updated_at = now()`;
    await audit(user.email, existing ? 'member.role_changed' : 'member.invited', ev.id, { email: b.email, role: b.role, ...(existing ? { from: existing.role } : {}) });
    let emailSent = false;
    if (!existing) {
      try {
        await ctx.mailer.sendMail({
          from: ctx.cfg.mailFrom, to: b.email,
          subject: `You have been invited to "${ev.name}" on Conspectus`,
          text: `${user.email} added you to the research event "${ev.name}" as ${ROLE_LABEL[b.role]}.\n\nOpen it here (sign in with this email address; you will receive a one-time code):\n${ctx.cfg.publicBaseUrl}/app/events/${ev.id}\n\nIf you did not expect this, you can ignore this email.`,
        });
        emailSent = true;
      } catch (e) {
        req.log.warn({ code: (e as any)?.code }, 'invitation email failed');
      }
    }
    reply.code(existing ? 200 : 201);
    return { member: { email: b.email, role: b.role }, emailSent };
  });

  app.patch('/api/events/:id/members/:email', async (req) => {
    const { user, ev } = await scope(req, 'own');
    const email = memberEmail(req);
    const { role } = parseBody(z.object({ role: z.enum(ROLES) }), req.body);
    const [row] = await ctx.sql`UPDATE event_members m SET role = ${role}, updated_at = now() FROM (SELECT role AS old FROM event_members WHERE event_id = ${ev.id} AND email = ${email}) o
      WHERE m.event_id = ${ev.id} AND m.email = ${email} RETURNING o.old`;
    if (!row) throw new HttpError(404, 'not_found');
    await audit(user.email, 'member.role_changed', ev.id, { email, role, from: row.old });
    return { member: { email, role } };
  });

  app.delete('/api/events/:id/members/:email', async (req) => {
    const { user, ev } = await scope(req, 'own');
    const email = memberEmail(req);
    const [row] = await ctx.sql`DELETE FROM event_members WHERE event_id = ${ev.id} AND email = ${email} RETURNING role`;
    if (!row) throw new HttpError(404, 'not_found');
    const [removed] = await ctx.sql`SELECT id FROM users WHERE email = ${email}`;
    if (removed) await stopSharesFor(ctx, removed.id, ev.id);
    await audit(user.email, 'member.revoked', ev.id, { email, role: row.role });
    return { ok: true };
  });

  /** Recent administrative actions on this event (owner only). */
  app.get('/api/events/:id/audit', async (req) => {
    const { ev } = await scope(req, 'own');
    const rows = await ctx.sql`SELECT at, actor, action, detail FROM audit_log WHERE event_id = ${ev.id} ORDER BY at DESC, id DESC LIMIT 100`;
    return { entries: rows.map((r: any) => ({ at: r.at, actor: r.actor, action: r.action, detail: r.detail })) };
  });
}
