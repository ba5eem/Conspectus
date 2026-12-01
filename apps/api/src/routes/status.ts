import type { FastifyInstance } from 'fastify';
import { connect } from 'node:net';
import { type Ctx } from '../context.ts';
import { getPlatformSettings } from '../platform.ts';

/**
 * Public status page (ADR 0020). The API samples each user-facing service every minute and keeps
 * 90 days of samples. The public view shows plain service names, current state, a 24-hour history
 * and any operator notice; never hostnames, versions, addresses or internal error text.
 */
export const COMPONENTS = [
  { id: 'dashboard', name: 'Dashboard and API' },
  { id: 'ingestion', name: 'Device ingestion (HTTPS, WebSocket)' },
  { id: 'mqtt', name: 'MQTT broker' },
  { id: 'provisioning', name: 'Event provisioning and teardown' },
  { id: 'email', name: 'Sign-in email' },
] as const;
const ORCHESTRATOR = process.env.ORCHESTRATOR_URL ?? 'http://orchestrator:3001';
const SAMPLE_MS = Number(process.env.STATUS_SAMPLE_MS ?? 60_000);

async function probe(ctx: Ctx): Promise<Record<string, boolean>> {
  const ok = async (fn: () => Promise<unknown>) => { try { await fn(); return true; } catch { return false; } };
  const tcp = (port: number) => new Promise<void>((res, rej) => {
    const s = connect({ host: '127.0.0.1', port }, () => { s.destroy(); res(); });
    s.setTimeout(3000, () => { s.destroy(); rej(new Error('timeout')); });
    s.on('error', rej);
  });
  const [db, cache, orch, mqtt, mail] = await Promise.all([
    ok(() => ctx.sql`SELECT 1`), ok(() => ctx.redis.ping()),
    ok(async () => { const r = await fetch(`${ORCHESTRATOR}/healthz`, { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw new Error('down'); }),
    process.env.MQTT_ENABLED === 'false' ? Promise.resolve(true) : ok(() => tcp(Number(process.env.MQTT_PORT ?? 1883))),
    ok(() => Promise.race([ctx.mailer.verify(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))])),
  ]);
  return { dashboard: db && cache, ingestion: db, mqtt: mqtt && db, provisioning: orch && db, email: mail };
}

export function startStatusSampler(ctx: Ctx, log: { warn: (o: object, m: string) => void }): () => void {
  let stopped = false;
  const run = async () => {
    try {
      const r = await probe(ctx);
      const rows = Object.entries(r).map(([component, ok]) => ({ component, ok }));
      await ctx.sql`INSERT INTO status_samples (component, ok) SELECT component, ok FROM jsonb_to_recordset(${ctx.sql.json(rows as any)}) AS x(component text, ok boolean)`;
      await ctx.sql`DELETE FROM status_samples WHERE at < now() - interval '90 days'`;
    } catch (e) {
      log.warn({ code: (e as any)?.code }, 'status sampling failed');
    }
  };
  // First sample after a short settling delay: right after a (re)start the broker listener and the
  // orchestrator may not be up yet, which would record false outages.
  const first = setTimeout(() => { if (!stopped) void run(); }, Number(process.env.STATUS_FIRST_SAMPLE_MS ?? 20_000));
  const t = setInterval(() => { if (!stopped) void run(); }, SAMPLE_MS);
  first.unref();
  t.unref();
  return () => { stopped = true; clearTimeout(first); clearInterval(t); };
}

export function registerStatus(app: FastifyInstance, ctx: Ctx): void {
  let cache: { at: number; body: any } | null = null;
  app.get('/api/status', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=15');
    if (cache && Date.now() - cache.at < 15_000) return cache.body;
    const startedAt = Date.now(); // cache age counts from when the data was read
    const settings = await getPlatformSettings(ctx);
    const rows = await ctx.sql`
      SELECT component, date_trunc('hour', at) AS hour, avg(ok::int)::float8 AS up, count(*)::int AS n
      FROM status_samples WHERE at > now() - interval '24 hours' GROUP BY 1, 2`;
    const latest = await ctx.sql`
      SELECT DISTINCT ON (component) component, ok, at FROM status_samples WHERE at > now() - interval '10 minutes' ORDER BY component, at DESC`;
    const nowHour = Math.floor(Date.now() / 3_600_000);
    const components = COMPONENTS.map((c) => {
      const last = latest.find((l: any) => l.component === c.id);
      const mine = rows.filter((r: any) => r.component === c.id);
      const total = mine.reduce((a: number, r: any) => a + r.n, 0);
      const up = total ? mine.reduce((a: number, r: any) => a + r.up * r.n, 0) / total : null;
      return {
        id: c.id, name: c.name,
        status: settings.maintenance.enabled && c.id === 'dashboard' ? 'maintenance' : !last ? 'unknown' : last.ok ? 'operational' : 'down',
        uptime24h: up,
        history: Array.from({ length: 24 }, (_, i) => {
          const h = nowHour - 23 + i;
          const r = mine.find((x: any) => Math.floor(new Date(x.hour).getTime() / 3_600_000) === h);
          return { hour: new Date(h * 3_600_000).toISOString(), up: r ? r.up : null };
        }),
      };
    });
    const down = components.filter((c) => c.status === 'down').length;
    const overall = settings.statusNotice?.level === 'outage' || down >= 3 ? 'outage'
      : settings.maintenance.enabled ? 'maintenance'
      : down > 0 || settings.statusNotice?.level === 'degraded' ? 'degraded' : 'operational';
    const body = {
      overall, updatedAt: new Date().toISOString(), components,
      notice: settings.statusNotice ?? null,
      maintenance: settings.maintenance.enabled ? { message: settings.maintenance.message } : null,
      note: 'Availability is measured by Conspectus itself every minute; if the whole service is unreachable this page is too.',
    };
    cache = { at: startedAt, body };
    return body;
  });
}
