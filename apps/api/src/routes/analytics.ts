import type { FastifyInstance, FastifyRequest } from 'fastify';
import { analyticsParamsSchema } from '#shared/analytics.ts';
import { HttpError, rateLimit, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';

/**
 * Research analytics (ADR 0013). The API only queues a run in the event DB; the event's own worker
 * computes it between telemetry batches, inside its CPU/memory limits. One active run per event.
 */
export function registerAnalytics(app: FastifyInstance, ctx: Ctx): void {
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const runDto = (r: any, withResult: boolean) => ({
    id: Number(r.id), status: r.status, params: r.params, requestedBy: r.requested_by,
    requestedAt: r.requested_at, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error,
    ...(withResult ? { result: r.result } : {}),
  });

  app.post('/api/events/:id/analytics/runs', async (req, reply) => {
    const { user, ev, db } = await scope(req);
    // Export and analytics workload limits (S25): bounded per event per hour, on top of one-at-a-time.
    if (!(await rateLimit(ctx.redis, `rl:job:analytics:${ev.id}`, 20, 3600))) throw new HttpError(429, 'rate_limited', 'too many analytics requests for this event in the last hour', { retryAfterSeconds: 600 });
    const p = parseBody(analyticsParamsSchema, req.body ?? {});
    const [active] = await db`SELECT * FROM analytics_runs WHERE status IN ('pending', 'running') ORDER BY id LIMIT 1`;
    if (active) { reply.code(200); return { run: runDto(active, false), note: 'a run is already in progress' }; }
    const start = p.includeTest ? ev.provision_at : ev.starts_at;
    const end = new Date(Math.min(Date.now(), new Date(ev.ends_at).getTime()));
    const params = { ...p, windowStart: new Date(start).toISOString(), windowEnd: end.toISOString() };
    const [row] = await db`INSERT INTO analytics_runs (params, requested_by) VALUES (${db.json(params as any)}, ${user.email}) RETURNING *`;
    reply.code(202);
    return { run: runDto(row, false) };
  });

  app.get('/api/events/:id/analytics', async (req) => {
    const { db } = await scope(req);
    const [latest] = await db`SELECT * FROM analytics_runs WHERE status = 'done' ORDER BY id DESC LIMIT 1`;
    const [active] = await db`SELECT * FROM analytics_runs WHERE status IN ('pending', 'running') ORDER BY id LIMIT 1`;
    const [failed] = await db`SELECT * FROM analytics_runs WHERE status = 'failed' AND id > ${latest?.id ?? 0} ORDER BY id DESC LIMIT 1`;
    const [{ last_msg }] = await db`SELECT max(received_at) AS last_msg FROM telemetry_raw`;
    return {
      latest: latest ? runDto(latest, true) : null,
      active: active ? runDto(active, false) : null,
      lastFailure: failed ? runDto(failed, false) : null,
      /** True when telemetry arrived after the latest run started. */
      stale: !!latest && !!last_msg && new Date(last_msg) > new Date(latest.started_at),
    };
  });

  app.get('/api/events/:id/analytics/runs/:rid', async (req) => {
    const { db } = await scope(req);
    const rid = Number((req.params as { rid: string }).rid);
    if (!Number.isSafeInteger(rid) || rid <= 0) throw new HttpError(404, 'not_found');
    const [row] = await db`SELECT * FROM analytics_runs WHERE id = ${rid}`;
    if (!row) throw new HttpError(404, 'not_found');
    return { run: runDto(row, true) };
  });

  /** The latest finished result as a downloadable JSON file (analytics.json in the archive layout). */
  app.get('/api/events/:id/analytics.json', async (req, reply) => {
    const { ev, db } = await scope(req);
    const [latest] = await db`SELECT result FROM analytics_runs WHERE status = 'done' ORDER BY id DESC LIMIT 1`;
    if (!latest) throw new HttpError(404, 'no_analytics', 'run analytics first');
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${ev.slug}-analytics.json"`);
    return JSON.stringify(latest.result, null, 2);
  });
}
