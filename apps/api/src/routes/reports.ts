import type { FastifyInstance, FastifyRequest } from 'fastify';
import { analyticsParamsSchema } from '#shared/analytics.ts';
import { HttpError, rateLimit, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';

/**
 * PDF research reports (ADR 0014). Queued in the event DB, rendered by the event's worker, stored
 * there (removed with the event). Preview opens inline; download is an attachment.
 */
export function registerReports(app: FastifyInstance, ctx: Ctx): void {
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const dto = (r: any) => ({ id: Number(r.id), status: r.status, requestedBy: r.requested_by, requestedAt: r.requested_at, startedAt: r.started_at, finishedAt: r.finished_at, bytes: r.bytes, pages: r.pages, error: r.error, includeTest: !!r.params?.includeTest });

  app.post('/api/events/:id/reports', async (req, reply) => {
    const { user, ev, db } = await scope(req);
    // Export and analytics workload limits (S25): bounded per event per hour, on top of one-at-a-time.
    if (!(await rateLimit(ctx.redis, `rl:job:reports:${ev.id}`, 12, 3600))) throw new HttpError(429, 'rate_limited', 'too many reports requests for this event in the last hour', { retryAfterSeconds: 600 });
    const p = parseBody(analyticsParamsSchema, req.body ?? {});
    const [active] = await db`SELECT id, status, requested_by, requested_at, started_at, finished_at, bytes, pages, error, params FROM reports WHERE status IN ('pending', 'running') ORDER BY id LIMIT 1`;
    if (active) { reply.code(200); return { report: dto(active), note: 'a report is already being generated' }; }
    const iso = (d: any) => new Date(d).toISOString();
    const params = {
      ...p,
      windowStart: iso(p.includeTest ? ev.provision_at : ev.starts_at),
      windowEnd: new Date(Math.min(Date.now(), new Date(ev.ends_at).getTime())).toISOString(),
      event: { name: ev.name, slug: ev.slug, description: ev.description ?? '', timezone: ev.timezone, state: ev.state, startsAt: iso(ev.starts_at), endsAt: iso(ev.ends_at), provisionAt: iso(ev.provision_at) },
    };
    const [row] = await db`INSERT INTO reports (params, requested_by) VALUES (${db.json(params as any)}, ${user.email}) RETURNING id, status, requested_by, requested_at, started_at, finished_at, bytes, pages, error, params`;
    reply.code(202);
    return { report: dto(row) };
  });

  app.get('/api/events/:id/reports', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT id, status, requested_by, requested_at, started_at, finished_at, bytes, pages, error, params FROM reports ORDER BY id DESC LIMIT 10`;
    return { reports: rows.map(dto) };
  });

  app.get('/api/events/:id/reports/:file', async (req, reply) => {
    const { ev, db } = await scope(req);
    const m = /^(\d{1,12})\.pdf$/.exec((req.params as { file: string }).file);
    if (!m) throw new HttpError(404, 'not_found');
    const [row] = await db`SELECT pdf, finished_at FROM reports WHERE id = ${Number(m[1])} AND status = 'done'`;
    if (!row) throw new HttpError(404, 'not_found');
    const download = (req.query as { download?: string }).download === '1';
    const name = `${ev.slug}-report-${new Date(row.finished_at).toISOString().slice(0, 10)}.pdf`;
    reply.header('content-type', 'application/pdf');
    reply.header('content-disposition', `${download ? 'attachment' : 'inline'}; filename="${name}"`);
    reply.header('cache-control', 'private, no-store');
    return reply.send(Buffer.from(row.pdf));
  });
}
