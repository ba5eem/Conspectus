import { createServer, type Server } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { CONTENT_TYPE, LATENCY_BUCKETS, Registry, processMetrics } from '#shared/metrics.ts';
import { CAPACITY_STATES, EVENT_STATES, LIVE_STATES } from '#shared/lifecycle.ts';
import type { Ctx } from './context.ts';
import { acceptedCacheSize, type IngestCounts } from './ingest-core.ts';
import { eventLoadCacheSize } from './capacity.ts';
import { effectiveMaxConcurrent, getPlatformSettings } from './platform.ts';

/**
 * Prometheus metrics for the API (ADR 0025). Served on a separate listener (METRICS_PORT, default
 * 9464) that is reachable on the control network only: Traefik has no route to it and it is not
 * published. Labels are route patterns, protocols, results and lifecycle states, never slugs,
 * event IDs, emails, client IPs or payload content.
 */
export interface MetricsRuntime { mqttClients(): number; wsConnections(): number; liveSubscribers(): number }

export function createApiMetrics(ctx: Ctx, rt: MetricsRuntime) {
  const reg = new Registry();
  processMetrics(reg, 'conspectus_api');

  const httpRequests = reg.counter('conspectus_http_requests_total', 'HTTP requests handled by the API, by route pattern and status class.', ['method', 'route', 'status']);
  const httpDuration = reg.histogram('conspectus_http_request_duration_seconds', 'API response time by route pattern (WebSocket routes measure the upgrade only).', ['method', 'route'], LATENCY_BUCKETS);
  const ingest = reg.counter('conspectus_ingest_messages_total', 'Telemetry messages processed by the ingestion core, by protocol and result.', ['protocol', 'result'])
    .init(...['rest', 'ws', 'mqtt', 'lorawan', 'demo', 'sim', 'phone'].flatMap((protocol) => ['accepted', 'rejected', 'duplicate'].map((result) => ({ protocol, result }))));

  reg.gauge('conspectus_mqtt_clients', 'Connected MQTT device clients.', [], (g) => g.set({}, rt.mqttClients()));
  reg.gauge('conspectus_ws_ingest_connections', 'Open WebSocket ingestion connections.', [], (g) => g.set({}, rt.wsConnections()));
  reg.gauge('conspectus_event_db_pool_recycles', 'Event database pools recycled by the watchdog since start (ADR 0034).', [], (g) => g.set({}, ctx.eventDbs.stats.recycled));
  reg.gauge('conspectus_event_db_slow_probes', 'Watchdog probes that waited more than 5 s for an event database connection since start.', [], (g) => g.set({}, ctx.eventDbs.stats.slowProbes));
  reg.gauge('conspectus_event_db_pools', 'Event database pools currently open in the API (two per live event in use).', [], (g) => g.set({}, ctx.eventDbs.pools.size));
  reg.gauge('conspectus_event_db_pools_evicted', 'Pools of events that stopped being live, evicted since start (#73).', [], (g) => g.set({}, ctx.eventDbs.stats.evicted));
  reg.gauge('conspectus_api_event_state_entries', 'Per-event entries in API memory caches (accepted counts, load), by cache.', ['cache'], (g) => { g.set({ cache: 'accepted' }, acceptedCacheSize()); g.set({ cache: 'load' }, eventLoadCacheSize()); });
  reg.gauge('conspectus_live_subscribers', 'Open live dashboard sockets.', [], (g) => g.set({}, rt.liveSubscribers()));

  reg.gauge('conspectus_events', 'Events by lifecycle state (researcher and demo).', ['state', 'kind'], async (g) => {
    const rows = await ctx.sql`SELECT state, is_demo, count(*)::int AS n FROM events GROUP BY state, is_demo`;
    g.reset();
    for (const s of EVENT_STATES) for (const kind of ['researcher', 'demo']) g.set({ state: s, kind }, 0);
    for (const r of rows) g.set({ state: r.state, kind: r.is_demo ? 'demo' : 'researcher' }, r.n);
  });
  reg.gauge('conspectus_event_capacity', 'Concurrent researcher events allowed (platform setting or configuration).', [], async (g) => {
    g.set({}, effectiveMaxConcurrent(ctx, await getPlatformSettings(ctx)));
  });
  reg.gauge('conspectus_events_holding_capacity', 'Researcher events that currently count against capacity.', [], async (g) => {
    const [r] = await ctx.sql`SELECT count(*)::int AS n FROM events WHERE NOT is_demo AND state = ANY(${CAPACITY_STATES as string[]})`;
    g.set({}, r.n);
  });
  reg.gauge('conspectus_maintenance_mode', '1 while maintenance mode is on.', [], async (g) => {
    g.set({}, (await getPlatformSettings(ctx)).maintenance.enabled ? 1 : 0);
  });

  // Per-event figures are summed across live events (no event label). Cached so that frequent
  // scrapes don't open a query per event DB each time.
  let eventCache: { at: number; backlog: number; jobs: number; dbBytes: number; unreachable: number } | null = null;
  let eventPending: Promise<void> | null = null;
  async function refreshEvents(): Promise<void> {
    const events = await ctx.sql`SELECT * FROM events WHERE state = ANY(${LIVE_STATES as string[]})`;
    const out = { at: Date.now(), backlog: 0, jobs: 0, dbBytes: 0, unreachable: 0 };
    await Promise.all(events.map(async (ev: any) => {
      try {
        const [r] = await ctx.eventDbs.get(ev)`SELECT
          (SELECT count(*)::int FROM telemetry_raw WHERE processed_at IS NULL) AS backlog,
          (SELECT count(*)::int FROM analytics_runs WHERE status IN ('pending','running')) +
          (SELECT count(*)::int FROM reports WHERE status IN ('pending','running')) +
          (SELECT count(*)::int FROM archives WHERE status IN ('pending','running')) AS jobs,
          pg_database_size(current_database())::bigint AS db_bytes`;
        out.backlog += r.backlog; out.jobs += r.jobs; out.dbBytes += Number(r.db_bytes);
      } catch { out.unreachable++; }
    }));
    eventCache = out;
  }
  async function eventFigures() {
    if (!eventCache || Date.now() - eventCache.at > 10_000) {
      eventPending ??= refreshEvents().finally(() => { eventPending = null; });
      await eventPending;
    }
    return eventCache!;
  }
  reg.gauge('conspectus_telemetry_backlog', 'Committed telemetry not yet processed by event workers, summed over live events.', [], async (g) => g.set({}, (await eventFigures()).backlog));
  reg.gauge('conspectus_event_jobs_pending', 'Analytics, report and archive jobs pending or running, summed over live events.', [], async (g) => g.set({}, (await eventFigures()).jobs));
  reg.gauge('conspectus_event_db_bytes', 'Event database size in bytes, summed over live events.', [], async (g) => g.set({}, (await eventFigures()).dbBytes));
  reg.gauge('conspectus_event_dbs_unreachable', 'Live events whose database did not answer the metrics query.', [], async (g) => g.set({}, (await eventFigures()).unreachable));

  return {
    registry: reg,
    observeIngest(c: IngestCounts): void {
      if (c.accepted) ingest.inc({ protocol: c.protocol, result: 'accepted' }, c.accepted);
      if (c.rejected) ingest.inc({ protocol: c.protocol, result: 'rejected' }, c.rejected);
      if (c.duplicates) ingest.inc({ protocol: c.protocol, result: 'duplicate' }, c.duplicates);
    },
    instrument(app: FastifyInstance): void {
      app.addHook('onResponse', async (req, reply) => {
        // Route pattern (bounded); requests that matched no route share one label.
        const route = req.routeOptions?.url ?? 'unmatched';
        const method = req.method;
        httpRequests.inc({ method, route, status: `${Math.floor(reply.statusCode / 100)}xx` });
        httpDuration.observe({ method, route }, reply.elapsedTime / 1000);
      });
    },
  };
}

export function startMetricsServer(reg: Registry, port: number): Server {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || (req.url !== '/metrics' && !req.url?.startsWith('/metrics?'))) { res.writeHead(404).end(); return; }
    reg.render().then(
      (body) => res.writeHead(200, { 'content-type': CONTENT_TYPE, 'cache-control': 'no-store' }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  server.listen(port, '0.0.0.0');
  return server;
}
