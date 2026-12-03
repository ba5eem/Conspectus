import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Readable } from 'node:stream';
import { analyticsParamsSchema } from '#shared/analytics.ts';
import { HttpError, rateLimit, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';

/**
 * Complete event archive (ADR 0015). Queued in the event DB, built by the event's worker into
 * event-owned chunk storage, downloadable by the owner for 24 hours, streamed chunk by chunk.
 */
export function registerArchives(app: FastifyInstance, ctx: Ctx): void {
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = 'edit') {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const COLS = 'id, status, requested_by, requested_at, started_at, finished_at, expires_at, progress, bytes, sha256, error, params, jsonb_array_length(coalesce(files, \'[]\')) AS file_count';
  const dto = (r: any) => ({
    id: Number(r.id), status: r.status, progress: r.progress, requestedBy: r.requested_by, requestedAt: r.requested_at, startedAt: r.started_at,
    finishedAt: r.finished_at, expiresAt: r.expires_at, bytes: r.bytes === null ? null : Number(r.bytes), sha256: r.sha256, error: r.error,
    fileCount: Number(r.file_count ?? 0), includeTest: !!r.params?.includeTest,
  });
  const iso = (d: any) => new Date(d).toISOString();

  app.post('/api/events/:id/archives', async (req, reply) => {
    const { user, ev, db } = await scope(req);
    // Export and analytics workload limits (S25): bounded per event per hour, on top of one-at-a-time.
    if (!(await rateLimit(ctx.redis, `rl:job:archives:${ev.id}`, 6, 3600))) throw new HttpError(429, 'rate_limited', 'too many archives requests for this event in the last hour', { retryAfterSeconds: 600 });
    const p = parseBody(analyticsParamsSchema, req.body ?? {});
    const [active] = await db.unsafe(`SELECT ${COLS} FROM archives WHERE status IN ('pending', 'running') ORDER BY id LIMIT 1`);
    if (active) { reply.code(200); return { archive: dto(active), note: 'an archive is already being built' }; }
    const params = {
      ...p,
      windowStart: iso(p.includeTest ? ev.provision_at : ev.starts_at),
      windowEnd: new Date(Math.min(Date.now(), new Date(ev.ends_at).getTime())).toISOString(),
      event: {
        id: ev.id, name: ev.name, slug: ev.slug, description: ev.description ?? '', timezone: ev.timezone, state: ev.state,
        startsAt: iso(ev.starts_at), endsAt: iso(ev.ends_at), provisionAt: iso(ev.provision_at), expiresAt: iso(ev.expires_at), createdAt: iso(ev.created_at),
        preflightSeconds: ev.preflight_seconds, postEventSeconds: ev.post_event_seconds, expectedDevices: ev.expected_devices,
        mapCenter: { lat: ev.map_center_lat, lon: ev.map_center_lon, zoom: ev.map_zoom },
      },
    };
    const [row] = await db`INSERT INTO archives (params, requested_by) VALUES (${db.json(params as any)}, ${user.email}) RETURNING id`;
    const [full] = await db.unsafe(`SELECT ${COLS} FROM archives WHERE id = $1`, [row.id]);
    reply.code(202);
    return { archive: dto(full) };
  });

  app.get('/api/events/:id/archives', async (req) => {
    const { db } = await scope(req);
    const rows = await db.unsafe(`SELECT ${COLS} FROM archives ORDER BY id DESC LIMIT 10`);
    return { archives: rows.map(dto) };
  });

  /** File list with checksums (the manifest's summary) for a finished archive. */
  app.get('/api/events/:id/archives/:aid/files', async (req) => {
    const { db } = await scope(req);
    const aid = Number((req.params as { aid: string }).aid);
    if (!Number.isSafeInteger(aid)) throw new HttpError(404, 'not_found');
    const [row] = await db`SELECT files FROM archives WHERE id = ${aid} AND status = 'done'`;
    if (!row) throw new HttpError(404, 'not_found');
    return { files: row.files };
  });

  app.get('/api/events/:id/archives/:file', async (req, reply) => {
    const { ev, db } = await scope(req);
    const m = /^(\d{1,12})\.zip$/.exec((req.params as { file: string }).file);
    if (!m) throw new HttpError(404, 'not_found');
    const aid = Number(m[1]);
    const [a] = await db`SELECT id, bytes, sha256, finished_at, expires_at FROM archives WHERE id = ${aid} AND status = 'done'`;
    if (!a) throw new HttpError(404, 'not_found', 'archive not found or no longer available');
    if (new Date(a.expires_at) < new Date()) throw new HttpError(410, 'expired', 'the download window for this archive has ended; request a new one');
    const [{ n }] = await db`SELECT count(*)::int AS n FROM archive_chunks WHERE archive_id = ${aid}`;
    async function* chunks() {
      for (let seq = 0; seq < n; seq++) {
        const [c] = await db`SELECT data FROM archive_chunks WHERE archive_id = ${aid} AND seq = ${seq}`;
        if (!c) throw new Error('archive chunk missing');
        yield Buffer.from(c.data);
      }
    }
    reply.header('content-type', 'application/zip');
    reply.header('content-length', String(a.bytes));
    reply.header('content-disposition', `attachment; filename="${ev.slug}-archive-${new Date(a.finished_at).toISOString().slice(0, 10)}.zip"`);
    reply.header('x-checksum-sha256', a.sha256);
    reply.header('cache-control', 'private, no-store');
    return reply.send(Readable.from(chunks()));
  });

  app.delete('/api/events/:id/archives/:aid', async (req) => {
    const { db } = await scope(req);
    const aid = Number((req.params as { aid: string }).aid);
    if (!Number.isSafeInteger(aid)) throw new HttpError(404, 'not_found');
    const rows = await db`UPDATE archives SET status = 'expired', error = 'deleted by the owner' WHERE id = ${aid} AND status IN ('done', 'failed') RETURNING id`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    await db`DELETE FROM archive_chunks WHERE archive_id = ${aid}`;
    return { ok: true };
  });
}
