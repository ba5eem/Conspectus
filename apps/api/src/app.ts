import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyWebsocket from '@fastify/websocket';
import postgres from 'postgres';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '#shared/config.ts';
import { HttpError, type Ctx } from './context.ts';
import { mailTransportOptions } from './mail.ts';
import { EventDbs } from './eventdb.ts';
import { registerAuth } from './routes/auth.ts';
import { registerAccount } from './routes/account.ts';
import { registerEvents } from './routes/events.ts';
import { registerResearch } from './routes/research.ts';
import { registerIngest } from './routes/ingest.ts';
import { registerOnboarding } from './routes/onboarding.ts';
import { registerSimulations, startSimulationRunner } from './simulations.ts';
import { registerMapFeatures } from './routes/mapfeatures.ts';
import { registerHistory } from './routes/history.ts';
import { registerAnalytics } from './routes/analytics.ts';
import { registerReports } from './routes/reports.ts';
import { registerArchives } from './routes/archives.ts';
import { registerLorawan } from './routes/lorawan.ts';
import { registerMembers } from './routes/members.ts';
import { registerLocation } from './routes/location.ts';
import { registerPublic } from './routes/public.ts';
import { registerAdmin } from './routes/admin.ts';
import { registerStatus, startStatusSampler } from './routes/status.ts';
import { registerFeedback } from './routes/feedback.ts';
import { registerDemo, startDemoManager } from './demo.ts';
import { registerGroups } from './routes/groups.ts';
import { registerTemplates } from './routes/templates.ts';
import { startTemplateApplier } from './blueprint.ts';
import { startAuthRetention } from './retention.ts';
import { startShareReconciler } from './routes/location.ts';
import { countIngest, getPlatformSettings } from './platform.ts';
import { forgetAccepted, setIngestLimiter, setLimitsUrl, setIngestObserver } from './ingest-core.ts';
import { forgetEventLoad, registerCapacity, startWaitlistMatcher, tieredIngestLimiter } from './capacity.ts';
import { isPlatformAdmin } from '#shared/platform.ts';
import { receiptKey, verifyReceipt } from '#shared/receipt.ts';
import { mapProvidersFromEnv } from '#shared/mapproviders.ts';
import { SITE_PAGES, sitePage, withPageMeta } from '#shared/site.ts';
import { currentUser } from './routes/auth.ts';
import { startMqtt, type MqttHandle } from './mqtt.ts';
import { MAX_WS_FRAME, registerWsIngest } from './ws-ingest.ts';
import { registerLive } from './live.ts';
import { createApiMetrics, startMetricsServer } from './metrics.ts';
import { EVENT_HOME_PATH, NOT_FOUND_PATH, ProxyTrust, makeRewriteUrl } from './hosts.ts';

const UNAVAILABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'CONNECT_TIMEOUT', 'ECONNRESET', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', '57P01']);

export async function buildApp(): Promise<FastifyInstance> {
  const cfg = loadConfig();
  const ctx: Ctx = {
    cfg,
    sql: postgres(cfg.databaseUrl, { max: 10, onnotice: () => {} }),
    redis: new Redis(cfg.redisUrl, { maxRetriesPerRequest: 2 }),
    mailer: nodemailer.createTransport(mailTransportOptions(cfg)),
    eventDbs: new EventDbs(cfg.masterKey),
  };

  const proxies = new ProxyTrust((process.env.TRUSTED_PROXY_HOSTS ?? '').split(',').map((s) => s.trim()));
  await proxies.refresh();
  proxies.start();
  const app = Fastify({
    logger: { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 1_048_576,
    // Only the reverse proxy may set X-Forwarded-For (ADR 0011).
    trustProxy: (address: string) => proxies.trusts(address),
    // <slug>.<base domain> → event-host routes (ADR 0011).
    rewriteUrl: makeRewriteUrl(cfg.publicBaseUrl),
  });
  // Prometheus metrics (ADR 0025): instrumented here, served on a separate internal listener.
  const runtime = { mqttClients: () => mqtt?.clientCount() ?? 0, wsConnections: () => wsIngest.connectionCount(), liveSubscribers: () => live.subscriberCount() };
  const metrics = createApiMetrics(ctx, runtime);
  metrics.instrument(app);
  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket, { options: { maxPayload: MAX_WS_FRAME, perMessageDeflate: false } });
  app.addContentTypeParser('text/csv', { parseAs: 'string', bodyLimit: 1_048_576 }, (_req, body, done) => done(null, body));

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) {
      if (typeof err.extra.retryAfterSeconds === 'number') reply.header('retry-after', String(err.extra.retryAfterSeconds));
      return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
    }
    if (UNAVAILABLE.has(err.code) || UNAVAILABLE.has(err.errno)) {
      req.log.warn({ code: err.code }, 'dependency unavailable');
      return reply.code(503).header('retry-after', '5').send({ error: 'unavailable', message: 'temporarily unavailable; retry later' });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: err.code ?? 'bad_request', message: err.message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal' });
  });

  app.get('/healthz', async (_req, reply) => {
    try {
      await ctx.sql`SELECT 1`;
      await ctx.redis.ping();
      return { status: 'ok' };
    } catch (err) {
      reply.code(503);
      return { status: 'unavailable', error: (err as Error).message };
    }
  });

  // Event hosts: "/" opens the event's dashboard on the app host; unknown paths are 404.
  app.get(`${EVENT_HOME_PATH}/:slug`, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    // Public events open their public page; members can continue to the dashboard from there.
    const [pub] = await ctx.sql`SELECT 1 FROM events WHERE slug = ${slug} AND visibility = 'public' AND state NOT IN ('destroying', 'destroyed') LIMIT 1`;
    return reply.redirect(`${cfg.publicBaseUrl}/${pub ? 'p' : 'app/e'}/${encodeURIComponent(slug)}`, 302);
  });
  app.all(NOT_FOUND_PATH, async (_req, reply) => reply.code(404).send({ error: 'not_found' }));

  let mqtt: MqttHandle | null = null;

  // Maintenance mode (ADR 0019): researcher dashboard/API paused with a message; sign-in, platform
  // admin, public status/pages and device ingestion keep working, so no telemetry is lost.
  const EXEMPT = /^\/api\/(auth\/|admin\/|platform$|public\/|demo|status|feedback$|v1\/|__)/;
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/') || EXEMPT.test(req.url)) return;
    const s = await getPlatformSettings(ctx);
    if (!s.maintenance.enabled) return;
    const user = await currentUser(ctx, req).catch(() => null);
    if (user && isPlatformAdmin(user.email)) return;
    reply.code(503).header('retry-after', '300').send({ error: 'maintenance', message: s.maintenance.message || 'Conspectus is under maintenance; please try again later.' });
    return reply;
  });

  registerAuth(app, ctx);
  registerAccount(app, ctx);
  registerEvents(app, ctx);
  registerResearch(app, ctx);
  registerGroups(app, ctx);
  registerTemplates(app, ctx);
  let stopTemplates: (() => void) | null = null;
  app.addHook('onReady', async () => { stopTemplates = startTemplateApplier(ctx, app.log); });
  registerHistory(app, ctx);
  registerAnalytics(app, ctx);
  registerReports(app, ctx);
  registerArchives(app, ctx);
  registerLorawan(app, ctx);
  registerMembers(app, ctx);
  registerLocation(app, ctx);
  registerPublic(app, ctx);
  registerAdmin(app, ctx, runtime);
  // S25: tiered event allowance (reserved / opportunistic / protection) + storage quota; S20 per-device limit.
  setIngestLimiter(tieredIngestLimiter(ctx, ctx.cfg.ingestLimits.perDevicePer10s));
  setLimitsUrl(`${ctx.cfg.publicBaseUrl}/free`);
  ctx.eventDbs.log = (level, obj, msg) => app.log[level](obj, msg);
  // Release pools and per-event counters once an event stops being live, even if no request notices (#73).
  ctx.eventDbs.stateOf = async (ids) => new Map((await ctx.sql`SELECT id, state FROM events WHERE id IN ${ctx.sql(ids)}`).map((r: any) => [r.id, r.state]));
  ctx.eventDbs.onEvict(forgetAccepted);
  ctx.eventDbs.onEvict(forgetEventLoad);
  registerCapacity(app, ctx);
  setIngestObserver((c) => { countIngest(ctx, c.accepted, c.rejected); metrics.observeIngest(c); });
  registerStatus(app, ctx);
  registerFeedback(app, ctx);
  registerDemo(app, ctx);
  let stopDemo: (() => void) | null = null;
  if (process.env.DEMO_DRIVER !== 'false') app.addHook('onReady', async () => { stopDemo = startDemoManager(ctx, app.log); });
  let stopWaitlist: (() => void) | null = null;
  if (process.env.WAITLIST_MATCHER !== 'false') app.addHook('onReady', async () => { stopWaitlist = startWaitlistMatcher(ctx, app.log); });
  let stopSim: (() => void) | null = null;
  if (process.env.SIM_RUNNER !== 'false') app.addHook('onReady', async () => { stopSim = startSimulationRunner(ctx, app.log); });
  let stopShares: (() => void) | null = null;
  if (process.env.SHARE_RECONCILER !== 'false') app.addHook('onReady', async () => { stopShares = startShareReconciler(ctx, app.log); });
  let stopRetention: (() => void) | null = null;
  if (process.env.AUTH_RETENTION !== 'false') app.addHook('onReady', async () => { stopRetention = startAuthRetention(ctx, app.log); });
  let stopSampler: (() => void) | null = null;
  if (process.env.STATUS_SAMPLER !== 'false') app.addHook('onReady', async () => { stopSampler = startStatusSampler(ctx, app.log); });

  /** Public operator flags for banners (no internals). */
  // Public key for verifying signed deletion receipts (S20).
  app.get('/api/receipts/public-key', async (_req, reply) => {
    const k = receiptKey(ctx.cfg.masterKey);
    reply.header('cache-control', 'public, max-age=3600');
    return { alg: 'Ed25519', keyId: k.keyId, publicKeyPem: k.publicKeyPem };
  });
  app.post('/api/receipts/verify', async (req) => {
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') throw new HttpError(400, 'invalid_receipt');
    return { valid: verifyReceipt(body, receiptKey(ctx.cfg.masterKey).publicKeyPem) };
  });
  // Search engines (SPEC §22): public pages only; generated so URLs are absolute for this deployment.
  app.get('/robots.txt', async (_req, reply) => {
    reply.type('text/plain').header('cache-control', 'public, max-age=3600');
    const allow = SITE_PAGES.filter((p) => p.sitemap).map((p) => `Allow: ${p.path === '/' ? '/$' : p.path === '/demo' ? '/demo$' : p.path}`).join('\n');
    return `User-agent: *\n${allow}\nDisallow: /app\nDisallow: /admin\nDisallow: /api/\nDisallow: /p/\nDisallow: /login\nSitemap: ${ctx.cfg.publicBaseUrl}/sitemap.xml\n`;
  });
  app.get('/sitemap.xml', async (_req, reply) => {
    reply.type('application/xml').header('cache-control', 'public, max-age=3600');
    const urls = SITE_PAGES.filter((p) => p.sitemap).map((p) => `  <url><loc>${ctx.cfg.publicBaseUrl}${p.path}</loc></url>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  });
  const mapProviders = mapProvidersFromEnv();
  app.get('/api/platform', async () => {
    const s = await getPlatformSettings(ctx);
    return { maintenance: s.maintenance.enabled ? s.maintenance : { enabled: false, message: '' }, registrationsPaused: s.registrationsPaused, eventCreationPaused: s.eventCreationPaused, map: mapProviders };
  });
  registerIngest(app, ctx);
  registerOnboarding(app, ctx);
  registerSimulations(app, ctx);
  registerMapFeatures(app, ctx);
  const wsIngest = registerWsIngest(app, ctx);
  const live = registerLive(app, ctx);

  const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, {
      root: webDist, wildcard: false, cacheControl: false, // explicit headers below
      index: false, // "/" goes to the page handler below, which adds the home page's meta tags
      setHeaders(res, path) {
        // Service worker and manifest must always be revalidated; hashed assets are immutable (ADR 0024).
        if (path.endsWith('sw.js') || path.endsWith('.webmanifest') || path.endsWith('index.html') || path.endsWith('offline.html')) res.header('cache-control', 'no-cache');
        else if (path.includes('/assets/')) res.header('cache-control', 'public, max-age=31536000, immutable');
        if (path.endsWith('.webmanifest')) res.header('content-type', 'application/manifest+json');
        if (path.endsWith('sw.js')) res.header('service-worker-allowed', '/');
      },
    });
  }
  // There is no pricing (ADR 0042): old links go to the free page.
  app.get('/pricing', (_req, reply) => reply.redirect('/free', 301));
  // SPA fallback for client-side routes; JSON 404 for the API.
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && existsSync(webDist)) {
      if (/^\/(app|admin|login|p\/|demo\/)/.test(req.url)) reply.header('x-robots-tag', 'noindex, nofollow'); // dashboards are never indexed
      const page = sitePage(req.url.split(/[?#]/)[0].replace(/(.)\/$/, '$1'));
      if (page) return reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(withPageMeta(readIndex(webDist), page, ctx.cfg.publicBaseUrl));
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  const metricsPort = Number(process.env.METRICS_PORT ?? 9464);
  let metricsServer: ReturnType<typeof startMetricsServer> | null = null;
  if (metricsPort > 0) app.addHook('onReady', async () => { metricsServer = startMetricsServer(metrics.registry, metricsPort); });

  if (process.env.MQTT_ENABLED !== 'false') {
    app.addHook('onReady', async () => { mqtt = await startMqtt(ctx, app.log, proxies.trusts); });
  }

  app.addHook('onClose', async () => {
    proxies.stop();
    metricsServer?.close();
    stopSampler?.();
    stopRetention?.();
    stopShares?.();
    stopDemo?.();
    stopSim?.();
    stopWaitlist?.();
    stopTemplates?.();
    if (mqtt) await mqtt.close();
    await ctx.eventDbs.closeAll();
    await ctx.sql.end({ timeout: 2 });
    ctx.redis.disconnect();
  });
  return app;
}

/** Public website pages get their own title, description and canonical URL in the served HTML (S32), so
 * crawlers and link previews see them without running the app. */
let indexHtml: string | null = null;
function readIndex(webDist: string): string {
  if (indexHtml === null || process.env.NODE_ENV !== 'production') indexHtml = readFileSync(`${webDist}/index.html`, 'utf8');
  return indexHtml;
}
