import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomToken, sha256 } from '#shared/crypto.ts';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { SCENARIO_KINDS, corrupt, messageAt, planAt, type ScenarioConfig } from '../../../services/simulator/src/scenarios.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from './context.ts';
import { loadEventFor, needFor, type Need } from './access.ts';
import { ingestMessages } from './ingest-core.ts';
import { requireUser } from './routes/auth.ts';
import { latestSchema } from './routes/research.ts';
import { assertReportingInterval } from './tierlimits.ts';

/**
 * Researcher-run simulations (S23, ADR 0029). A researcher starts a scenario from the dashboard; the
 * API creates flagged simulated devices (counted against the event's device limit) and, once per
 * second, sends their generated telemetry through the genuine ingestion core, under the normal rate
 * limits. State lives in the event DB, so simulations survive API restarts and die with the event.
 */
const ACTIVE_SET = 'sim:active';
const LOCK_KEY = 'sim:runner-lock';
const TICK_MS = 1000;
const MAX_PER_BATCH = 200;

const optionsSchema = z.object({
  name: z.string().trim().min(1).max(80).default('Simulation'),
  scenario: z.enum(SCENARIO_KINDS),
  deviceCount: z.number().int().min(1).max(100),
  intervalSeconds: z.number().int().min(1).max(3600).default(10),
  seed: z.number().int().min(0).max(2 ** 31 - 1).optional(),
  radiusMeters: z.number().min(10).max(50_000).default(300),
  speedMps: z.number().min(0).max(100).optional(),
  waypoints: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).min(2).max(50).optional(),
  batteryDrainPerHour: z.number().min(0).max(100).default(10),
  noise: z.number().min(0).max(1).default(0.05),
  dropoutRate: z.number().min(0).max(0.9).default(0),
  duplicateRate: z.number().min(0).max(0.5).default(0),
  invalidRate: z.number().min(0).max(0.5).default(0),
  /** Route through the first geofence to produce entry/exit alerts. */
  geofenceViolations: z.boolean().default(false),
  durationMinutes: z.number().int().min(1).max(72 * 60).optional(),
  devicePrefix: z.string().regex(/^[a-z][a-z0-9-]{0,20}$/).default('sim'),
});

const dto = (s: any) => ({
  id: s.id, name: s.name, status: s.status, scenario: s.config.kind, deviceCount: s.config.deviceCount, intervalSeconds: s.config.intervalSeconds,
  seed: s.config.seed, options: s.config.options ?? {}, stats: s.stats, endsAt: s.ends_at, stoppedReason: s.stopped_reason, createdBy: s.created_by,
  createdAt: s.created_at, updatedAt: s.updated_at,
});

export function currentStep(s: any, now = Date.now()): number {
  return s.step_offset + Math.floor((now - Number(s.anchor_ms)) / (s.config.intervalSeconds * 1000));
}
export const epochOf = (s: any, step: number) => Number(s.anchor_ms) + (step - s.step_offset) * s.config.intervalSeconds * 1000;

/** Sends what each device owes up to step `upTo` (all of it when `force`, e.g. before pausing). */
async function advance(ctx: Ctx, ev: any, db: any, s: any, upTo: number, force = false): Promise<{ done: boolean }> {
  const devices = await db`SELECT id, device_key, token_hash FROM devices WHERE simulation_id = ${s.id} AND revoked_at IS NULL ORDER BY device_key`;
  const cfg = s.config as ScenarioConfig;
  const cursor: Record<string, number> = { ...s.cursor };
  const stats = { sent: 0, accepted: 0, duplicates: 0, rejected: 0, invalid: 0, throttled: 0, ...s.stats };
  let buffered = 0;
  for (let i = 0; i < devices.length; i++) {
    const d = devices[i];
    const idx = Number(d.device_key.split('-').pop()) - 1; // sim-<n>: stable device index for the scenario
    const last = cursor[d.device_key] ?? s.step_offset - 1;
    if (last >= upTo) continue;
    if (!force && !planAt(cfg, idx, upTo).online) { buffered += upTo - last; continue; } // offline: data waits on the "device"
    const batch: Record<string, unknown>[] = [];
    let step = last;
    while (step < upTo && batch.length < MAX_PER_BATCH) {
      step++;
      const plan = planAt(cfg, idx, step);
      let msg = messageAt(cfg, d.device_key, idx, step, epochOf(s, step), s.run_id);
      if (plan.invalid) { msg = corrupt(msg, cfg, idx, step); stats.invalid++; }
      batch.push(msg);
      if (plan.duplicate) batch.push(msg); // same message_id: reported as a duplicate, stored once
    }
    try {
      const r = await ingestMessages(ev, db, d, batch, 'sim');
      stats.sent += batch.length; stats.accepted += r.accepted; stats.duplicates += r.duplicates; stats.rejected += r.rejected;
      cursor[d.device_key] = step;
      if (step < upTo) buffered += upTo - step;
    } catch (e) {
      if (e instanceof HttpError && e.status === 429) { stats.throttled++; buffered += upTo - last; continue; } // normal limits apply
      throw e;
    }
  }
  stats.buffered = buffered;
  await db`UPDATE simulations SET cursor = ${db.json(cursor)}, stats = ${db.json(stats)}, updated_at = now() WHERE id = ${s.id}`;
  return { done: buffered === 0 };
}

export function startSimulationRunner(ctx: Ctx, log: { warn: (o: object, m: string) => void }): () => void {
  const me = randomToken(8);
  let busy = false;
  const evCache = new Map<string, { at: number; ev: any }>();
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const got = await ctx.redis.set(LOCK_KEY, me, 'PX', TICK_MS * 5, 'NX');
      if (!got && (await ctx.redis.get(LOCK_KEY)) !== me) return;
      await ctx.redis.pexpire(LOCK_KEY, TICK_MS * 5);
      for (const eventId of await ctx.redis.smembers(ACTIVE_SET)) {
        let hit = evCache.get(eventId);
        if (!hit || Date.now() - hit.at > 5000) {
          const [ev] = await ctx.sql`SELECT * FROM events WHERE id = ${eventId}`;
          hit = { at: Date.now(), ev };
          evCache.set(eventId, hit);
        }
        const ev = hit.ev;
        if (!ev || !LIVE_STATES.includes(ev.state) || ev.destroy_requested_at) { await ctx.redis.srem(ACTIVE_SET, eventId); continue; }
        try {
          const db = ctx.eventDbs.get(ev, 'ingest');
          const sims = await db`SELECT * FROM simulations WHERE status = 'running'`;
          if (!sims.length) { await ctx.redis.srem(ACTIVE_SET, eventId); continue; }
          for (const s of sims) {
            if (s.ends_at && new Date(s.ends_at).getTime() <= Date.now()) {
              await advance(ctx, ev, db, s, currentStep(s), true);
              await db`UPDATE simulations SET status = 'stopped', stopped_reason = 'duration reached', updated_at = now() WHERE id = ${s.id}`;
              continue;
            }
            await advance(ctx, ev, db, s, currentStep(s));
          }
        } catch (e) {
          log.warn({ err: (e as Error).message, eventId }, 'simulation tick failed');
        }
      }
    } finally { busy = false; }
  };
  const t = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  return () => clearInterval(t);
}

export function registerSimulations(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, db: ctx.eventDbs.get(ev) };
  }
  const load = async (db: any, sid: string) => {
    if (!UUID_RE.test(sid)) throw new HttpError(404, 'not_found');
    const [s] = await db`SELECT * FROM simulations WHERE id = ${sid}`;
    if (!s) throw new HttpError(404, 'not_found');
    return s;
  };

  app.get('/api/events/:id/simulations', async (req) => {
    const { db } = await scope(req, 'view');
    return { simulations: (await db`SELECT * FROM simulations ORDER BY created_at DESC LIMIT 20`).map(dto) };
  });

  app.post('/api/events/:id/simulations', async (req, reply) => {
    const { user, ev, db } = await scope(req, 'edit');
    if (!LIVE_STATES.includes(ev.state)) throw new HttpError(409, 'event_not_live', 'simulations run while the event is live (preflight, active or post-event)');
    const o = parseBody(optionsSchema, req.body);
    assertReportingInterval(ev.tier, o.intervalSeconds, 'simulated reporting interval');
    const [{ running }] = await db`SELECT count(*)::int AS running FROM simulations WHERE status <> 'stopped'`;
    if (running >= 3) throw new HttpError(409, 'too_many_simulations', 'at most 3 simulations at a time per event; stop one first');
    const schema = (await latestSchema(db))?.definition ?? null;
    if (!schema) throw new HttpError(400, 'no_schema', 'define the telemetry schema first: simulated devices send its fields');
    const fence = o.geofenceViolations ? (await db`SELECT ST_Y(ST_Centroid(geom)) AS lat, ST_X(ST_Centroid(geom)) AS lon FROM geofences WHERE active ORDER BY created_at LIMIT 1`)[0] : null;
    if (o.geofenceViolations && !fence) throw new HttpError(400, 'no_geofence', 'draw a geofence first to simulate violations');
    const seed = o.seed ?? Math.floor(Math.random() * 2 ** 31);
    const config: ScenarioConfig & { options: object } = {
      kind: o.scenario, seed, deviceCount: o.deviceCount, intervalSeconds: o.intervalSeconds,
      center: { lat: ev.map_center_lat, lon: ev.map_center_lon }, radiusMeters: o.radiusMeters, speedMps: o.speedMps, waypoints: o.waypoints,
      batteryDrainPerHour: o.batteryDrainPerHour, noise: o.noise, dropoutRate: o.dropoutRate, duplicateRate: o.duplicateRate, invalidRate: o.invalidRate,
      violationTarget: fence ? { lat: fence.lat, lon: fence.lon } : null,
      fields: schema.fields.map((f) => ({ name: f.name, type: f.type, min: f.min, max: f.max, enum: f.enum })), mapping: schema.mapping as any,
      options: { radiusMeters: o.radiusMeters, dropoutRate: o.dropoutRate, duplicateRate: o.duplicateRate, invalidRate: o.invalidRate, noise: o.noise, batteryDrainPerHour: o.batteryDrainPerHour, geofenceViolations: o.geofenceViolations },
    };
    const max = ctx.cfg.beta.maxDevicesPerEvent;
    const sim = await db.begin(async (tx: any) => {
      // Simulated devices count against the event's device limit like physical ones (S20 lock).
      await tx`SELECT pg_advisory_xact_lock(7101)`;
      const [{ n }] = await tx`SELECT count(*)::int AS n FROM devices WHERE revoked_at IS NULL`;
      if (n + o.deviceCount > max) throw new HttpError(409, 'beta_limit', `this event has ${n} active devices; ${o.deviceCount} simulated devices would exceed the limit of ${max}`, { limit: 'devices', max, active: n });
      const runId = randomToken(4).toLowerCase();
      const [s] = await tx`INSERT INTO simulations (name, config, run_id, anchor_ms, created_by, ends_at)
        VALUES (${o.name}, ${tx.json(config as any)}, ${runId}, ${Date.now()}, ${user.email}, ${o.durationMinutes ? new Date(Date.now() + o.durationMinutes * 60_000) : null}) RETURNING *`;
      for (let i = 1; i <= o.deviceCount; i++) {
        const key = `${o.devicePrefix}-${runId}-${i}`;
        // Simulated devices never get a usable credential: the platform sends on their behalf.
        await tx`INSERT INTO devices (device_key, name, description, token_hash, token_prefix, simulated, simulation_id)
          VALUES (${key}, ${`Simulated ${o.scenario.replace('_', ' ')} ${i}`}, ${`Simulated by "${o.name}" (seed ${seed})`}, ${sha256(`unusable:${randomToken(24)}`)}, 'simulated', true, ${s.id})`;
      }
      return s;
    });
    await ctx.redis.sadd(ACTIVE_SET, ev.id);
    await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'event.simulation_started', ${ev.id}, ${ctx.sql.json({ scenario: o.scenario, devices: o.deviceCount, seed })})`;
    reply.code(201);
    return { simulation: dto(sim) };
  });

  for (const action of ['pause', 'resume', 'stop'] as const) {
    app.post(`/api/events/:id/simulations/:sid/${action}`, async (req) => {
      const { user, ev, db } = await scope(req, 'edit');
      const s = await load(db, (req.params as { sid: string }).sid);
      if (action === 'resume') {
        if (s.status !== 'paused') throw new HttpError(409, 'invalid_transition', `simulation is ${s.status}`);
        await db`UPDATE simulations SET status = 'running', anchor_ms = ${Date.now()}, updated_at = now() WHERE id = ${s.id}`;
        await ctx.redis.sadd(ACTIVE_SET, ev.id);
      } else {
        if (s.status === 'stopped' || (action === 'pause' && s.status !== 'running')) throw new HttpError(409, 'invalid_transition', `simulation is ${s.status}`);
        if (s.status === 'running') {
          // Deliver what offline devices buffered before the clock stops.
          const step = currentStep(s);
          await advance(ctx, ev, db, s, step, true);
          await db`UPDATE simulations SET status = ${action === 'pause' ? 'paused' : 'stopped'}, step_offset = ${step + 1},
            stopped_reason = ${action === 'stop' ? `stopped by ${user.email}` : null}, updated_at = now() WHERE id = ${s.id}`;
        } else {
          await db`UPDATE simulations SET status = 'stopped', stopped_reason = ${`stopped by ${user.email}`}, updated_at = now() WHERE id = ${s.id}`;
        }
      }
      return { simulation: dto((await db`SELECT * FROM simulations WHERE id = ${s.id}`)[0]) };
    });
  }

  /** Revokes a simulation's devices (frees device slots); their recorded data stays, flagged as simulated. */
  app.post('/api/events/:id/simulations/:sid/remove-devices', async (req) => {
    const { db } = await scope(req, 'edit');
    const s = await load(db, (req.params as { sid: string }).sid);
    if (s.status !== 'stopped') throw new HttpError(409, 'invalid_transition', 'stop the simulation first');
    const rows = await db`UPDATE devices SET revoked_at = COALESCE(revoked_at, now()) WHERE simulation_id = ${s.id} RETURNING 1`;
    return { revoked: rows.length };
  });
}
