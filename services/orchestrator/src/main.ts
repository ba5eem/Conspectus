import { createServer } from 'node:http';
import Docker from 'dockerode';
import postgres from 'postgres';
import { Redis } from 'ioredis';
import { loadConfig } from '#shared/config.ts';
import { EventInfra } from './infra.ts';
import { Lifecycle } from './lifecycle.ts';
import { WAKE_CHANNEL } from '#shared/names.ts';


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
lifecycle.kick();

const server = createServer(async (req, res) => {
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
  res.writeHead(404).end();
});
server.listen(3001, '127.0.0.1', () => log('listening (health only) on 127.0.0.1:3001'));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    clearInterval(timer);
    server.close();
    sub.disconnect();
    redis.disconnect();
    sql.end({ timeout: 2 }).finally(() => process.exit(0));
  });
}
