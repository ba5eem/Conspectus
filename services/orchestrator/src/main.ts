import { createServer } from 'node:http';
import Docker from 'dockerode';
import postgres from 'postgres';
import { Redis } from 'ioredis';
import { loadConfig } from '#shared/config.ts';
import { EventInfra } from './infra.ts';
import { Lifecycle } from './lifecycle.ts';
import { WAKE_CHANNEL } from '#shared/names.ts';
import { statsToken } from '#shared/platform.ts';
import { safeEqualHex } from '#shared/crypto.ts';
import { collectStats } from './stats.ts';
import { registerDockerMetrics, registry } from './metrics.ts';
import { CONTENT_TYPE } from '#shared/metrics.ts';


const cfg = loadConfig();
const docker = new Docker({ socketPath: '/var/run/docker.sock' });
const sql = postgres(cfg.databaseUrl, { max: 4, onnotice: () => {} });
const redis = new Redis(cfg.redisUrl, { maxRetriesPerRequest: 2 });
const sub = new Redis(cfg.redisUrl);
const log = (msg: string) => console.log(`[orchestrator] ${new Date().toISOString()} ${msg}`);

const lifecycle = new Lifecycle(sql, redis, new EventInfra(docker, cfg.composeProject), cfg, log);

// Wake-ups from the API make transitions immediate; the interval is the persistent fallback.
await sub.subscribe(WAKE_CHANNEL);
sub.on('message', () => lifecycle.kick());
const timer = setInterval(() => lifecycle.kick(), cfg.orchestratorIntervalMs);
await lifecycle.releaseOwnLeases().catch((e) => log(`lease recovery failed: ${(e as Error).message}`));
lifecycle.kick();

registerDockerMetrics(docker);

const server = createServer(async (req, res) => {
  // Prometheus metrics (ADR 0025): control network only, not published or proxied.
  if (req.url === '/metrics' && req.method === 'GET') {
    try {
      res.writeHead(200, { 'content-type': CONTENT_TYPE, 'cache-control': 'no-store' }).end(await registry.render());
    } catch {
      res.writeHead(500).end();
    }
    return;
  }
  if (req.url === '/healthz') {
    try {
      await docker.ping();
      await sql`SELECT 1`;
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
    } catch (err) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ status: 'unavailable', error: (err as Error).message }));
    }
    return;
  }
  // Read-only resource snapshot for the platform admin dashboard (ADR 0019), shared-secret protected.
  if (req.url === '/stats' && req.method === 'GET') {
    const auth = String(req.headers.authorization ?? '');
    if (!auth.startsWith('Bearer ') || !safeEqualHex(auth.slice(7), STATS_TOKEN)) { res.writeHead(401).end(); return; }
    try {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await collectStats(docker)));
    } catch (err) {
      res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: (err as Error).message }));
    }
    return;
  }
  res.writeHead(404).end();
});
const STATS_TOKEN = statsToken(cfg.masterKey);
// Health stays local; /stats is reachable on the control network for the API only (bearer token).
server.listen(3001, '0.0.0.0', () => log('listening on :3001 (healthz, metrics, token-protected stats)'));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    clearInterval(timer);
    server.close();
    sub.disconnect();
    redis.disconnect();
    sql.end({ timeout: 2 }).finally(() => process.exit(0));
  });
}
