import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isPlatformAdmin } from '#shared/platform.ts';
import { HttpError, parseBody, rateLimit, type Ctx } from '../context.ts';
import { requireUser } from './auth.ts';

/**
 * Beta feedback (ADR 0020, spec §24). Signed-in users report bugs, feature requests and usability
 * problems. Diagnostics are optional, previewed and consented in the browser, and the server only
 * accepts a fixed, small set of technical fields: never research data, credentials or telemetry.
 * Operators review, categorize and resolve feedback; changes are audited.
 */
const KINDS = ['bug', 'feature', 'usability', 'other'] as const;
const STATUSES = ['new', 'triaged', 'planned', 'resolved', 'wontfix'] as const;
const short = (n: number) => z.string().max(n);
/** The only diagnostic fields accepted. Paths are stripped of query strings and fragments. */
export const diagnosticsSchema = z.object({
  appVersion: short(40).optional(),
  userAgent: short(300).optional(),
  viewport: short(20).optional(),
  timezone: short(64).optional(),
  language: short(20).optional(),
  path: short(200).optional(),
  time: short(40).optional(),
  recentErrors: z.array(short(300)).max(5).optional(),
}).strict();
const stripPath = (p?: string) => (p ? p.split(/[?#]/)[0].slice(0, 200) : undefined);

export function registerFeedback(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/feedback', async (req, reply) => {
    const user = await requireUser(ctx, req);
    if (!(await rateLimit(ctx.redis, `rl:feedback:${user.id}`, 10, 3600))) throw new HttpError(429, 'rate_limited', 'at most 10 feedback messages per hour');
    const b = parseBody(z.object({
      kind: z.enum(KINDS), message: z.string().trim().min(3).max(4000), page: short(200).optional(),
      diagnostics: diagnosticsSchema.optional(),
    }), req.body);
    const diag = b.diagnostics ? { ...b.diagnostics, path: stripPath(b.diagnostics.path) } : null;
    const [row] = await ctx.sql`INSERT INTO feedback (user_id, email, kind, message, page, diagnostics)
      VALUES (${user.id}, ${user.email}, ${b.kind}, ${b.message}, ${stripPath(b.page) ?? null}, ${diag ? ctx.sql.json(diag as any) : null}) RETURNING id`;
    if (b.kind === 'bug') {
      const admins = (process.env.PLATFORM_ADMIN_EMAILS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (admins.length) {
        await ctx.mailer.sendMail({ from: ctx.cfg.mailFrom, to: admins.join(', '), subject: `Conspectus bug report #${row.id}`,
          text: `A bug report was submitted. Review it in the admin dashboard (Feedback).\n\n${b.message.slice(0, 500)}` }).catch(() => {});
      }
    }
    reply.code(201);
    return { id: Number(row.id), note: 'Thank you. The platform operator reviews every report.' };
  });

  // ---- Operator review ----
  async function requireAdmin(req: FastifyRequest) {
    const user = await requireUser(ctx, req);
    if (!isPlatformAdmin(user.email)) throw new HttpError(404, 'not_found');
    return user;
  }
  app.get('/api/admin/feedback', async (req) => {
    await requireAdmin(req);
    const q = req.query as { status?: string; kind?: string };
    const status = (STATUSES as readonly string[]).includes(q.status ?? '') ? q.status! : null;
    const kind = (KINDS as readonly string[]).includes(q.kind ?? '') ? q.kind! : null;
    const rows = await ctx.sql`
      SELECT * FROM feedback WHERE (${status}::text IS NULL OR status = ${status}) AND (${kind}::text IS NULL OR kind = ${kind})
      ORDER BY (status = 'new') DESC, created_at DESC LIMIT 300`;
    const [counts] = await ctx.sql`SELECT count(*) FILTER (WHERE status = 'new')::int AS new, count(*)::int AS total FROM feedback`;
    return {
      counts,
      feedback: rows.map((f: any) => ({ id: Number(f.id), email: f.email, kind: f.kind, message: f.message, page: f.page, diagnostics: f.diagnostics, status: f.status, category: f.category, operatorNote: f.operator_note, createdAt: f.created_at, updatedAt: f.updated_at, resolvedAt: f.resolved_at })),
    };
  });
  app.patch('/api/admin/feedback/:fid', async (req) => {
    const admin = await requireAdmin(req);
    const fid = Number((req.params as { fid: string }).fid);
    if (!Number.isSafeInteger(fid) || fid <= 0) throw new HttpError(404, 'not_found');
    const b = parseBody(z.object({ status: z.enum(STATUSES).optional(), category: z.string().trim().max(40).nullable().optional(), note: z.string().trim().max(1000).nullable().optional() }), req.body);
    const [row] = await ctx.sql`UPDATE feedback SET
        status = COALESCE(${b.status ?? null}, status),
        category = CASE WHEN ${b.category !== undefined} THEN ${b.category ?? null} ELSE category END,
        operator_note = CASE WHEN ${b.note !== undefined} THEN ${b.note ?? null} ELSE operator_note END,
        resolved_at = CASE WHEN ${b.status ?? null}::text IN ('resolved', 'wontfix') THEN now() WHEN ${b.status ?? null}::text IS NOT NULL THEN NULL ELSE resolved_at END,
        updated_at = now()
      WHERE id = ${fid} RETURNING id, status, category`;
    if (!row) throw new HttpError(404, 'not_found');
    await ctx.sql`INSERT INTO audit_log (actor, action, detail) VALUES (${admin.email}, 'admin.feedback_updated', ${ctx.sql.json({ id: fid, ...b } as any)})`;
    return { id: fid, status: row.status, category: row.category };
  });
}
