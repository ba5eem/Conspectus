import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomToken, sha256, shortId } from '#shared/crypto.ts';
import { DEMO_SCENARIOS, demoScenario, type DemoScenario } from '#shared/demo.ts';
import { LIVE_STATES, computeWindows } from '#shared/lifecycle.ts';
import { blueprintSchema } from '#shared/templates.ts';
import { applyBlueprint } from './blueprint.ts';
import { WAKE_CHANNEL } from '#shared/names.ts';
import { HttpError, rateLimit, type Ctx } from './context.ts';
import { ingestMessages } from './ingest-core.ts';
import { activeAppReview, getPlatformSettings } from './platform.ts';
import { loadAlerts, loadState } from './routes/research.ts';

/**
 * Public demo (ADR 0021). One shared, isolated event stack per enabled scenario (not one per
 * visitor), owned by a system account and excluded from researcher capacity. The API drives
 * synthetic telemetry through the genuine ingestion core every few seconds; the event worker
 * processes it like any other data. Visitors get a read-only, rate-limited view.
 */
export const DEMO_OWNER = 'demo@conspectus.invalid';
// One reading per device every 10 s: the demo follows the same minimum interval as every event (ADR 0034).
const TICK_MS = Number(process.env.DEMO_TICK_MS ?? 10_000);
const EVENT_HOURS = 24;
const ANALYTICS_EVERY_MS = 10 * 60_000;
const LOCK_KEY = 'demo:driver-lock';
const PUBLIC_RATE = Number(process.env.PUBLIC_RATE_PER_MIN ?? 240);

/**
 * App Store review event (I4, ADR 0040): while review access is configured, a private copy of the drone demo runs
 * alongside the public demo, owned by the demo system account, with the review address as an observer. The
 * reviewer can watch it and share their phone's location without that appearing on any public map.
 */
export const REVIEW_SCENARIO = 'app-review';
function reviewScenario(): DemoScenario {
  const base = demoScenario('drones')!;
  return { ...base, id: REVIEW_SCENARIO, title: 'App Review',
    description: 'A private event for App Review: simulated drones searching the Venice lagoon. Watch the map, devices and alerts, and try sharing your location.' };
}
const scenarioFor = (id: string): DemoScenario | undefined => (id === REVIEW_SCENARIO ? reviewScenario() : demoScenario(id));

async function currentEvent(ctx: Ctx, scenario: string): Promise<any | null> {
  const [ev] = await ctx.sql`SELECT * FROM events WHERE is_demo AND demo_scenario = ${scenario} AND state NOT IN ('destroying', 'destroyed')
    ORDER BY (state IN ('preflight', 'active')) DESC, created_at DESC LIMIT 1`;
  return ev ?? null;
}

export function startDemoManager(ctx: Ctx, log: { info: (m: string) => void; warn: (o: object, m: string) => void }): () => void {
  const me = randomToken(8);
  const lastAnalytics = new Map<string, number>();
  const synced = new Set<string>();
  let stopped = false;
  let busy = false;

  async function ownerId(): Promise<string> {
    // System account: suspended so nobody can sign in as it.
    const [u] = await ctx.sql`INSERT INTO users (email, suspended_at, suspended_reason) VALUES (${DEMO_OWNER}, now(), 'system account for the public demo')
      ON CONFLICT (email) DO UPDATE SET suspended_at = COALESCE(users.suspended_at, now()) RETURNING id`;
    return u.id;
  }

  async function create(sc: DemoScenario): Promise<void> {
    const startsAt = new Date(Date.now() + 30_000);
    const endsAt = new Date(startsAt.getTime() + EVENT_HOURS * 3600_000);
    const { provisionAt, expiresAt } = computeWindows(startsAt, endsAt, 30, 60);
    const review = sc.id === REVIEW_SCENARIO;
    const fields = sc.schema.fields.filter((f) => f.type === 'number' && !['latitude', 'longitude'].includes(f.name)).map((f) => f.name);
    await ctx.sql`
      INSERT INTO events (short_id, owner_id, name, description, slug, timezone, starts_at, ends_at, preflight_seconds, post_event_seconds,
        provision_at, expires_at, expected_devices, map_center_lat, map_center_lon, map_zoom, state, visibility, public_settings, is_demo, demo_scenario, tier, expected_interval_seconds)
      VALUES (${shortId()}, ${await ownerId()}, ${review ? sc.title : `Demo: ${sc.title}`}, ${sc.description}, ${review ? `review-${shortId().slice(0, 6)}` : `demo-${sc.id}-${shortId().slice(0, 6)}`}, 'UTC',
        ${startsAt}, ${endsAt}, 30, 60, ${provisionAt}, ${expiresAt}, ${sc.devices.length}, ${sc.center.lat}, ${sc.center.lon}, ${sc.center.zoom},
        'scheduled', ${review ? 'private' : 'public'}, ${ctx.sql.json({ fields, alerts: true } as any)}, true, ${sc.id}, 'demo', ${Math.max(10, TICK_MS / 1000)})`;
    await ctx.sql`INSERT INTO audit_log (actor, action, detail) VALUES ('demo', 'demo.event_created', ${ctx.sql.json({ scenario: sc.id } as any)})`;
    await ctx.redis.publish(WAKE_CHANNEL, '1').catch(() => 0);
    log.info(`demo: created event for ${sc.id}`);
  }

  async function setup(db: any, sc: DemoScenario): Promise<void> {
    const [{ n }] = await db`SELECT count(*)::int AS n FROM devices`;
    if (n > 0) return;
    await applyBlueprint(db, blueprintSchema.parse({ schema: { fields: sc.schema.fields, mapping: sc.schema.mapping, additionalFields: 'keep' }, geofences: sc.geofences, rules: sc.rules }));
    for (const d of sc.devices) {
      const token = `cxd_${randomToken(24)}`; // never shown or stored in clear
      await db`INSERT INTO devices (device_key, name, token_hash, token_prefix) VALUES (${d.id}, ${d.name}, ${sha256(token)}, ${token.slice(0, 10)}) ON CONFLICT DO NOTHING`;
    }
  }

  async function tick(): Promise<void> {
    // Only one API process drives the demo.
    const got = await ctx.redis.set(LOCK_KEY, me, 'PX', TICK_MS * 3, 'NX');
    if (!got && (await ctx.redis.get(LOCK_KEY)) !== me) return;
    await ctx.redis.pexpire(LOCK_KEY, TICK_MS * 3);
    const settings = await getPlatformSettings(ctx);
    const wanted = new Set<string>(settings.demo.enabled ? settings.demo.scenarios : []);
    const review = await activeAppReview(ctx);
    if (review) wanted.add(REVIEW_SCENARIO);
    // Stop scenarios that are no longer wanted.
    const stale = await ctx.sql`SELECT id, demo_scenario FROM events WHERE is_demo AND state NOT IN ('destroying', 'destroyed') AND destroy_requested_at IS NULL`;
    for (const e of stale) {
      if (!wanted.has(e.demo_scenario)) {
        await ctx.sql`UPDATE events SET destroy_requested_at = now() WHERE id = ${e.id}`;
        await ctx.eventDbs.drop(e.id);
        await ctx.redis.publish(WAKE_CHANNEL, '1').catch(() => 0);
      }
    }
    for (const id of wanted) {
      const sc = scenarioFor(id);
      if (!sc) continue;
      const ev = await currentEvent(ctx, id);
      // The review address is an observer of every review event (also after account deletion and sign-in again).
      if (id === REVIEW_SCENARIO && ev && review) {
        await ctx.sql`INSERT INTO event_members (event_id, email, role, invited_by) VALUES (${ev.id}, ${review.email}, 'observer', ${DEMO_OWNER})
          ON CONFLICT (event_id, email) DO NOTHING`;
      }
      // Roll over ahead of the end so the demo never goes dark.
      const endingSoon = ev && new Date(ev.ends_at).getTime() - Date.now() < 10 * 60_000;
      if (!ev || ev.state === 'post_event' || ev.state === 'failed' || endingSoon) {
        const [newer] = await ctx.sql`SELECT 1 FROM events WHERE is_demo AND demo_scenario = ${id} AND state IN ('scheduled', 'provisioning') LIMIT 1`;
        if (!newer && (!ev || ev.state !== 'scheduled')) await create(sc);
      }
      if (!ev || !LIVE_STATES.includes(ev.state) || ev.state === 'post_event') continue;
      const db = ctx.eventDbs.get(ev, 'ingest');
      await setup(db, sc);
      if (!synced.has(ev.id)) {
        // A running demo follows changes to its scenario (a moved area) without waiting for the daily rollover.
        for (const f of sc.geofences) {
          await db`UPDATE geofences SET geom = ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: 'Polygon', coordinates: [f.ring] })}), 4326) WHERE name = ${f.name}`;
        }
        await ctx.sql`UPDATE events SET map_center_lat = ${sc.center.lat}, map_center_lon = ${sc.center.lon}, map_zoom = ${sc.center.zoom} WHERE id = ${ev.id}`;
        synced.add(ev.id);
      }
      const devices = await db`SELECT id, device_key, token_hash FROM devices WHERE revoked_at IS NULL`;
      const now = Date.now();
      for (const d of devices) {
        const i = sc.devices.findIndex((x) => x.id === d.device_key);
        if (i < 0) continue;
        const t = Math.floor(now / TICK_MS) * TICK_MS;
        await ingestMessages(ev, db, d as any, [{ message_id: `${d.device_key}-${t}`, timestamp: new Date(t).toISOString(), ...sc.sample(i, t) }], 'demo');
      }
      if ((lastAnalytics.get(ev.id) ?? 0) < now - ANALYTICS_EVERY_MS) {
        const [active] = await db`SELECT 1 FROM analytics_runs WHERE status IN ('pending', 'running') LIMIT 1`;
        if (!active) {
          const params = { includeTest: false, outlierMethod: 'zscore', windowStart: new Date(ev.starts_at).toISOString(), windowEnd: new Date().toISOString() };
          await db`INSERT INTO analytics_runs (params, requested_by) VALUES (${db.json(params as any)}, 'demo')`;
        }
        lastAnalytics.set(ev.id, now);
      }
    }
  }

  const loop = setInterval(() => {
    if (stopped || busy) return;
    busy = true;
    tick().catch((e) => log.warn({ code: (e as any)?.code, msg: (e as Error).message?.slice(0, 120) }, 'demo tick failed')).finally(() => { busy = false; });
  }, TICK_MS);
  loop.unref();
  return () => { stopped = true; clearInterval(loop); };
}

/** Read-only public demo API (rate-limited; no credentials, no exports, no writes). */
export function registerDemo(app: FastifyInstance, ctx: Ctx): void {
  async function live(req: FastifyRequest, reply: FastifyReply) {
    if (!(await rateLimit(ctx.redis, `rl:pub:${req.ip}`, PUBLIC_RATE, 60))) throw new HttpError(429, 'rate_limited', 'too many requests; slow down');
    const sc = demoScenario((req.params as { id: string }).id);
    if (!sc) throw new HttpError(404, 'not_found');
    const settings = await getPlatformSettings(ctx);
    if (!settings.demo.enabled || !settings.demo.scenarios.includes(sc.id as any)) throw new HttpError(404, 'demo_offline', 'this demonstration is not running');
    const ev = await currentEvent(ctx, sc.id);
    reply.header('cache-control', 'public, max-age=2');
    reply.header('x-robots-tag', 'noindex');
    return { sc, ev, db: ev && LIVE_STATES.includes(ev.state) ? ctx.eventDbs.get(ev) : null };
  }

  app.get('/api/demo', async (_req, reply) => {
    const settings = await getPlatformSettings(ctx);
    reply.header('cache-control', 'public, max-age=5');
    const running = await ctx.sql`SELECT demo_scenario, state, starts_at FROM events WHERE is_demo AND state IN ('provisioning', 'preflight', 'active', 'post_event', 'scheduled')`;
    return {
      enabled: settings.demo.enabled,
      scenarios: DEMO_SCENARIOS.map((s) => {
        const on = settings.demo.enabled && settings.demo.scenarios.includes(s.id as any);
        const ev = running.find((r: any) => r.demo_scenario === s.id && LIVE_STATES.includes(r.state)) ?? running.find((r: any) => r.demo_scenario === s.id);
        return { id: s.id, title: s.title, description: s.description, devices: s.devices.length, available: on, status: !on ? 'offline' : !ev ? 'starting' : LIVE_STATES.includes(ev.state) ? 'live' : 'starting' };
      }),
    };
  });

  app.get('/api/demo/:id', async (req, reply) => {
    const { sc, ev, db } = await live(req, reply);
    const geofences = db ? (await db`SELECT name, ST_AsGeoJSON(geom)::json AS geometry FROM geofences ORDER BY name`) : [];
    return {
      scenario: { id: sc.id, title: sc.title, description: sc.description, center: sc.center, fields: sc.schema.fields.filter((f) => !['latitude', 'longitude'].includes(f.name)), rules: sc.rules },
      status: !ev ? 'starting' : LIVE_STATES.includes(ev.state) ? 'live' : 'starting', startsAt: ev?.starts_at ?? null,
      geofences: geofences.map((g: any) => ({ name: g.name, geometry: g.geometry })),
    };
  });

  app.get('/api/demo/:id/state', async (req, reply) => {
    const { ev, db } = await live(req, reply);
    if (!db) return { devices: [], alerts: [], counts: null };
    const s = await loadState(ev, db);
    return {
      counts: s.counts,
      devices: s.devices.map((d: any) => ({ deviceId: d.deviceId, name: d.name, position: d.position, lastMeasuredAt: d.lastMeasuredAt, online: d.online, values: d.values, messageCount: d.messageCount })),
      alerts: (await loadAlerts(db)).slice(0, 30).map((a: any) => ({ kind: a.kind, deviceId: a.deviceId, measuredAt: a.measuredAt, message: a.message })),
    };
  });

  app.get('/api/demo/:id/tracks', async (req, reply) => {
    const { db } = await live(req, reply);
    if (!db) return { devices: [] };
    const minutes = Math.min(Math.max(Number((req.query as { minutes?: string }).minutes ?? 30) || 30, 1), 120);
    const rows = await db`
      WITH p AS (SELECT d.device_key, r.measured_at, r.lat, r.lon, row_number() OVER (PARTITION BY r.device_id ORDER BY r.measured_at) AS rn, count(*) OVER (PARTITION BY r.device_id) AS n
                 FROM telemetry_raw r JOIN devices d ON d.id = r.device_id WHERE r.lat IS NOT NULL AND r.measured_at > now() - ${`${minutes} minutes`}::interval)
      SELECT device_key, json_agg(json_build_array((extract(epoch FROM measured_at) * 1000)::bigint, lat, lon) ORDER BY measured_at) AS points
      FROM p WHERE n <= 600 OR rn % ceil(n::numeric / 600)::int = 0 OR rn = n GROUP BY device_key ORDER BY device_key`;
    return { minutes, devices: rows.map((r: any) => ({ deviceId: r.device_key, points: r.points })) };
  });

  app.get('/api/demo/:id/analytics', async (req, reply) => {
    const { db } = await live(req, reply);
    if (!db) return { result: null };
    const [row] = await db`SELECT result, finished_at FROM analytics_runs WHERE status = 'done' ORDER BY id DESC LIMIT 1`;
    if (!row) return { result: null };
    const r = row.result;
    return { finishedAt: row.finished_at, result: { overview: r.overview, window: r.window, devices: r.devices.map((d: any) => ({ deviceId: d.deviceId, messages: d.messages, availability: d.availability, distanceMeters: d.distanceMeters, battery: d.battery })), fields: Object.fromEntries(Object.entries(r.fields).map(([k, v]: any) => [k, { overall: v.overall, trend: v.trend }])), alerts: r.alerts, schema: r.schema, methods: r.methods } };
  });
}
