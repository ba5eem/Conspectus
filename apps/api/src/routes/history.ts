import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Sql } from 'postgres';
import { z } from 'zod';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';

/**
 * Historical playback (ADR 0012). Owner-only, read-only queries against the event DB, each in a
 * short transaction with a statement timeout so playback can't starve live ingestion.
 * Positions come from telemetry_raw.lat/lon (measured only); nothing is interpolated server-side.
 */
const DEVICE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MAX_POINTS_PER_DEVICE = 10_000;
const MAX_POINTS_TOTAL = 60_000;

/**
 * Per-device sample size for /history/tracks: what was asked for, but never more than the total budget
 * allows across `deviceCount` devices. Sampling keeps the first and last point as well (+2 per device).
 */
export function trackPointBudget(requested: number, deviceCount: number): number {
  return Math.max(10, Math.min(requested, Math.floor(MAX_POINTS_TOTAL / Math.max(1, deviceCount)) - 2));
}
const QUERY_TIMEOUT = '5s';
/** Opening Playback samples every position of the range: about 3–5 s on a full free-tier event (2.6 M readings). */
const TRACKS_TIMEOUT = '15s';

/**
 * Heavy Playback queries (summary, tracks) scan the event's whole history. At most one runs per event at a time
 * and identical concurrent requests share its result (S27 follow-up, ADR 0034): five researchers opening Playback
 * on a full free-tier event used to run ten 2 GB scans at once, the event database became disk-bound and device
 * ingestion timed out. Beyond HEAVY_QUEUE_MAX waiting requests, answer 503 so clients retry.
 */
const HEAVY_QUEUE_MAX = 10;
const heavyTail = new Map<string, Promise<unknown>>();
const heavyWaiting = new Map<string, number>();
const heavyInFlight = new Map<string, Promise<unknown>>();
export function heavyQuery<T>(eventId: string, key: string, fn: () => Promise<T>): Promise<T> {
  const shared = heavyInFlight.get(`${eventId}|${key}`);
  if (shared) return shared as Promise<T>;
  const waiting = heavyWaiting.get(eventId) ?? 0;
  if (waiting >= HEAVY_QUEUE_MAX) {
    return Promise.reject(new HttpError(503, 'history_busy', 'Playback queries for this event are queued; retry in a few seconds', { retryAfterSeconds: 5 }));
  }
  heavyWaiting.set(eventId, waiting + 1);
  const prev = heavyTail.get(eventId) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => fn());
  const settled = run.then(() => {}, () => {}).finally(() => {
    heavyWaiting.set(eventId, (heavyWaiting.get(eventId) ?? 1) - 1);
    heavyInFlight.delete(`${eventId}|${key}`);
    if (heavyTail.get(eventId) === settled) { heavyTail.delete(eventId); heavyWaiting.delete(eventId); }
  });
  heavyTail.set(eventId, settled);
  heavyInFlight.set(`${eventId}|${key}`, run);
  return run;
}

function parseTime(v: unknown, name: string): Date | undefined {
  if (v === undefined || v === '') return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'invalid_time', `${name} must be an ISO 8601 timestamp`);
  return d;
}

function parseDevices(v: unknown): string[] | null {
  if (v === undefined || v === '') return null;
  const list = String(v).split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length > 200 || list.some((d) => !DEVICE_KEY_RE.test(d))) throw new HttpError(400, 'invalid_devices', 'devices: comma-separated device ids');
  return list;
}

/** Runs read-only playback queries with a timeout, inside one transaction. */
async function bounded<T>(db: Sql, fn: (tx: any) => Promise<T>, timeout = QUERY_TIMEOUT): Promise<T> {
  return db.begin('READ ONLY', async (tx) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '${timeout}'`);
    return fn(tx);
  }) as Promise<T>;
}

const annotationSchema = z.object({
  at: z.string().datetime({ offset: true }),
  text: z.string().trim().min(1).max(1000),
  deviceId: z.string().regex(DEVICE_KEY_RE).optional(),
});

export function registerHistory(app: FastifyInstance, ctx: Ctx): void {
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

  /** Time range, per-device coverage and typical reporting interval (for gap detection). */
  app.get('/api/events/:id/history/summary', async (req) => {
    const { ev, db } = await scope(req);
    const q = req.query as { includeTest?: string };
    const includeTest = q.includeTest === 'true';
    return heavyQuery(ev.id, `summary:${includeTest}`, () => bounded(db, async (tx) => {
      // One aggregate pass, plus each device's median interval from its latest 500 readings (index scan). A window
      // function over every reading exceeded the 5 s limit on a full free-tier event (2.6 M readings), so Playback
      // couldn't open (S27 follow-up). The median only sets the gap threshold (3× the typical interval).
      const rows = await tx`
        WITH agg AS (
          SELECT device_id, count(*)::int AS messages, count(lat)::int AS positions, min(measured_at) AS first, max(measured_at) AS last
          FROM telemetry_raw WHERE (${includeTest}::boolean OR NOT is_test) GROUP BY device_id
        )
        SELECT d.device_key, d.name, coalesce(a.messages, 0) AS messages, coalesce(a.positions, 0) AS positions, a.first, a.last, mi.median_interval
        FROM devices d LEFT JOIN agg a ON a.device_id = d.id
        LEFT JOIN LATERAL (
          SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS median_interval
          FROM (SELECT extract(epoch FROM measured_at - lag(measured_at) OVER (ORDER BY measured_at)) AS gap
                FROM (SELECT r.measured_at FROM telemetry_raw r WHERE r.device_id = d.id AND (${includeTest}::boolean OR NOT r.is_test)
                      ORDER BY r.measured_at DESC LIMIT 500) latest) g
        ) mi ON a.device_id IS NOT NULL
        ORDER BY d.device_key`;
      const withData = rows.filter((r: any) => r.first);
      const first = withData.length ? new Date(Math.min(...withData.map((r: any) => new Date(r.first).getTime()))) : null;
      const last = withData.length ? new Date(Math.max(...withData.map((r: any) => new Date(r.last).getTime()))) : null;
      const [{ n: annotations }] = await tx`SELECT count(*)::int AS n FROM annotations`;
      return {
        event: { startsAt: iso(ev.starts_at), endsAt: iso(ev.ends_at), provisionAt: iso(ev.provision_at) },
        includeTest,
        range: { first: iso(first), last: iso(last) },
        annotations,
        devices: rows.map((r: any) => ({
          deviceId: r.device_key, name: r.name, messages: r.messages, positions: r.positions,
          first: iso(r.first), last: iso(r.last),
          medianIntervalSeconds: r.median_interval === null ? null : Number(r.median_interval),
        })),
      };
    }));
  });

  /** Measured positions per device, ordered by measurement time, evenly sampled above maxPoints. */
  app.get('/api/events/:id/history/tracks', async (req) => {
    const { ev, db } = await scope(req);
    const q = req.query as Record<string, string | undefined>;
    const from = parseTime(q.from, 'from') ?? new Date(0);
    const to = parseTime(q.to, 'to') ?? new Date('9999-01-01T00:00:00Z');
    if (from > to) throw new HttpError(400, 'invalid_range', 'from must be before to');
    const devices = parseDevices(q.devices);
    const includeTest = q.includeTest === 'true';
    const requested = Math.min(Math.max(Number(q.maxPoints ?? 2000) || 2000, 10), MAX_POINTS_PER_DEVICE);
    const key = `tracks:${from.toISOString()}:${to.toISOString()}:${includeTest}:${requested}:${devices?.join(',') ?? '*'}`;
    return heavyQuery(ev.id, key, () => bounded(db, async (tx) => {
      // Sample per device so the total always fits MAX_POINTS_TOTAL. Before S27 a 100-device event asked
      // for 3000 points each, ran the whole query and then answered 413 (found by the benchmark suite).
      const [{ n: deviceCount }] = devices === null
        ? await tx`SELECT count(*)::int AS n FROM devices`
        : [{ n: devices.length }];
      const maxPoints = trackPointBudget(requested, deviceCount);
      const rows = await tx`
        WITH pts AS (
          SELECT d.device_key, r.measured_at, r.lat, r.lon,
                 row_number() OVER (PARTITION BY r.device_id ORDER BY r.measured_at, r.id) AS rn,
                 count(*) OVER (PARTITION BY r.device_id) AS n
          FROM telemetry_raw r JOIN devices d ON d.id = r.device_id
          WHERE r.lat IS NOT NULL AND r.measured_at BETWEEN ${from} AND ${to}
            AND (${includeTest}::boolean OR NOT r.is_test)
            AND (${devices === null}::boolean OR d.device_key = ANY(${devices ?? []}::text[]))
        )
        SELECT device_key, n::int AS total, ceil(n::numeric / ${maxPoints})::int AS stride,
               json_agg(json_build_array((extract(epoch FROM measured_at) * 1000)::bigint, lat, lon) ORDER BY measured_at) AS points
        FROM pts
        WHERE n <= ${maxPoints} OR rn = 1 OR rn = n OR rn % ceil(n::numeric / ${maxPoints})::int = 0
        GROUP BY device_key, n ORDER BY device_key`;
      let total = 0;
      const out = rows.map((r: any) => {
        total += r.points.length;
        return { deviceId: r.device_key, total: r.total, returned: r.points.length, stride: Math.max(r.stride, 1), sampled: r.points.length < r.total, points: r.points };
      });
      if (total > MAX_POINTS_TOTAL) throw new HttpError(413, 'too_many_points', `narrow the time range, devices or maxPoints (would return ${total} points)`);
      return { from: from.toISOString(), to: to.toISOString(), maxPoints, sampled: out.some((d: any) => d.sampled), devices: out };
    }, TRACKS_TIMEOUT));
  });

  /** State at time t: each device's last message at or before t (full payload) and its next message. */
  app.get('/api/events/:id/history/at', async (req) => {
    const { db } = await scope(req);
    const q = req.query as Record<string, string | undefined>;
    const t = parseTime(q.t, 't');
    if (!t) throw new HttpError(400, 'invalid_time', 't is required');
    const devices = parseDevices(q.devices);
    const includeTest = q.includeTest === 'true';
    return bounded(db, async (tx) => {
      const rows = await tx`
        SELECT d.device_key, d.name,
               p.message_id AS p_id, p.measured_at AS p_at, p.lat AS p_lat, p.lon AS p_lon, p.payload AS p_payload, p.is_test AS p_test,
               n.measured_at AS n_at, n.lat AS n_lat, n.lon AS n_lon
        FROM devices d
        LEFT JOIN LATERAL (
          SELECT message_id, measured_at, lat, lon, payload, is_test FROM telemetry_raw
          WHERE device_id = d.id AND measured_at <= ${t} AND (${includeTest}::boolean OR NOT is_test)
          ORDER BY measured_at DESC, id DESC LIMIT 1) p ON true
        LEFT JOIN LATERAL (
          SELECT measured_at, lat, lon FROM telemetry_raw
          WHERE device_id = d.id AND measured_at > ${t} AND (${includeTest}::boolean OR NOT is_test)
          ORDER BY measured_at, id LIMIT 1) n ON true
        WHERE (${devices === null}::boolean OR d.device_key = ANY(${devices ?? []}::text[]))
        ORDER BY d.device_key`;
      return {
        t: t.toISOString(),
        devices: rows.map((r: any) => ({
          deviceId: r.device_key, name: r.name,
          previous: r.p_at ? {
            messageId: r.p_id, measuredAt: iso(r.p_at), isTest: r.p_test, values: r.p_payload,
            position: r.p_lat === null ? null : { lat: r.p_lat, lon: r.p_lon },
            ageSeconds: (t.getTime() - new Date(r.p_at).getTime()) / 1000,
          } : null,
          next: r.n_at ? { measuredAt: iso(r.n_at), position: r.n_lat === null ? null : { lat: r.n_lat, lon: r.n_lon } } : null,
        })),
      };
    });
  });

  /** Alerts (geofence enter/exit, thresholds) by measurement time. */
  app.get('/api/events/:id/history/alerts', async (req) => {
    const { db } = await scope(req);
    const q = req.query as Record<string, string | undefined>;
    const from = parseTime(q.from, 'from') ?? new Date(0);
    const to = parseTime(q.to, 'to') ?? new Date('9999-01-01T00:00:00Z');
    const devices = parseDevices(q.devices);
    return bounded(db, async (tx) => {
      const rows = await tx`
        SELECT a.id, a.kind, d.device_key, g.name AS geofence, a.rule_id, a.measured_at, a.value, a.message
        FROM alerts a JOIN devices d ON d.id = a.device_id LEFT JOIN geofences g ON g.id = a.geofence_id
        WHERE a.measured_at BETWEEN ${from} AND ${to} AND (${devices === null}::boolean OR d.device_key = ANY(${devices ?? []}::text[]))
        ORDER BY a.measured_at, a.id LIMIT 5000`;
      return {
        truncated: rows.length === 5000,
        alerts: rows.map((a: any) => ({ id: Number(a.id), kind: a.kind, deviceId: a.device_key, geofence: a.geofence, ruleId: a.rule_id, measuredAt: iso(a.measured_at), value: a.value, message: a.message })),
      };
    });
  });

  // ---- Research annotations ----
  const annotationDto = (a: any) => ({ id: Number(a.id), at: iso(a.at), text: a.text, deviceId: a.device_key ?? null, createdBy: a.created_by, createdAt: iso(a.created_at) });

  app.get('/api/events/:id/annotations', async (req) => {
    const { db } = await scope(req);
    const rows = await db`SELECT a.*, d.device_key FROM annotations a LEFT JOIN devices d ON d.id = a.device_id ORDER BY a.at, a.id LIMIT 2000`;
    return { annotations: rows.map(annotationDto) };
  });

  app.post('/api/events/:id/annotations', async (req, reply) => {
    const { user, db } = await scope(req);
    const b = parseBody(annotationSchema, req.body);
    let deviceUuid: string | null = null;
    if (b.deviceId) {
      const [d] = await db`SELECT id FROM devices WHERE device_key = ${b.deviceId}`;
      if (!d) throw new HttpError(400, 'unknown_device', `no device ${b.deviceId}`);
      deviceUuid = d.id;
    }
    const [row] = await db`INSERT INTO annotations (at, text, device_id, created_by) VALUES (${new Date(b.at)}, ${b.text}, ${deviceUuid}, ${user.email}) RETURNING *`;
    reply.code(201);
    return { annotation: annotationDto({ ...row, device_key: b.deviceId ?? null }) };
  });

  app.delete('/api/events/:id/annotations/:aid', async (req) => {
    const { db } = await scope(req);
    const aid = Number((req.params as { aid: string }).aid);
    if (!Number.isSafeInteger(aid) || aid <= 0) throw new HttpError(404, 'not_found');
    const rows = await db`DELETE FROM annotations WHERE id = ${aid} RETURNING id`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };
  });
}
