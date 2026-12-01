import { createServer } from 'node:http';
import Docker from 'dockerode';
import postgres from 'postgres';
import { loadConfig } from '#shared/config.ts';

const cfg = loadConfig();
const docker = new Docker({ socketPath: '/var/run/docker.sock' });
const sql = postgres(cfg.databaseUrl, { max: 4, onnotice: () => {} });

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
server.listen(3001, '127.0.0.1', () => console.log('orchestrator listening (health only) on 127.0.0.1:3001'));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    server.close();
    sql.end({ timeout: 2 }).finally(() => process.exit(0));
  });
}
