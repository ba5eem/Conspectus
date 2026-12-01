import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import postgres from 'postgres';
import { Redis } from 'ioredis';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '#shared/config.ts';

export async function buildApp(): Promise<FastifyInstance> {
  const cfg = loadConfig();
  const sql = postgres(cfg.databaseUrl, { max: 10, onnotice: () => {} });
  const redis = new Redis(cfg.redisUrl, { maxRetriesPerRequest: 2 });

  const app = Fastify({
    logger: { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 1_048_576,
    trustProxy: false,
  });

  app.get('/healthz', async (_req, reply) => {
    try {
      await sql`SELECT 1`;
      await redis.ping();
      return { status: 'ok' };
    } catch (err) {
      reply.code(503);
      return { status: 'unavailable', error: (err as Error).message };
    }
  });

  const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
    // SPA fallback for client-side routes.
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.sendFile('index.html');
      reply.code(404).send({ error: 'not_found' });
    });
  }

  app.addHook('onClose', async () => {
    await sql.end({ timeout: 2 });
    redis.disconnect();
  });
  return app;
}
