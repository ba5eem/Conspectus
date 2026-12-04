import { createHash } from 'node:crypto';

/** Slugs that can never be used for events (subdomain-safe, infrastructure names). */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'www', 'app', 'api', 'admin', 'demo', 'status', 'docs', 'mqtt', 'ingest', 'mail', 'auth',
  'static', 'assets', 'traefik', 'grafana', 'prometheus', 'metrics', 'mailpit', 'smtp',
  'login', 'signup', 'help', 'support', 'blog', 'cdn', 'ws', 'conspectus',
]);

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export function validateSlug(slug: string): string | null {
  if (!SLUG_RE.test(slug)) return 'slug must be 3-40 chars: lowercase letters, digits, hyphens; no leading/trailing hyphen';
  if (slug.includes('--')) return 'slug must not contain consecutive hyphens';
  if (RESERVED_SLUGS.has(slug)) return `slug "${slug}" is reserved`;
  return null;
}

export interface Config {
  nodeEnv: string;
  databaseUrl: string;
  redisUrl: string;
  smtpHost: string;
  smtpPort: number;
  /** Implicit TLS (port 465). Otherwise STARTTLS, which is required in production. */
  smtpSecure: boolean;
  /** SMTP credentials (production providers); both empty = no authentication (Mailpit in development). */
  smtpUser: string;
  smtpPassword: string;
  /** Production requires TLS for SMTP unless explicitly turned off (staging Mailpit only). */
  smtpRequireTls: boolean;
  mailFrom: string;
  publicBaseUrl: string;
  masterKey: Buffer;
  maxConcurrentEvents: number;
  devFastLifecycle: boolean;
  composeProject: string;
  eventDbImage: string;
  eventWorkerImage: string;
  orchestratorIntervalMs: number;
  /**
   * App Store review access (I4, ADR 0040): one review address that signs in with a fixed six-digit code, and a
   * private review event. Off unless both are set (production secrets only). Remove either to switch it off.
   */
  appReview: { email: string; code: string } | null;
  /** Standard limits for every account (SPEC §4, ADR 0042), enforced on the server. The key keeps its historical name. */
  beta: { maxLiveSeconds: number; maxDevicesPerEvent: number; maxOverlappingEventsPerAccount: number };
  /** Basic ingestion protection (S20): messages per 10 s window, per device and per event. */
  ingestLimits: { perDevicePer10s: number; perEventPer10s: number };
}

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`missing required env ${name}`);
  return v;
}

export function loadConfig(): Config {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const rawKey = env('CONSPECTUS_MASTER_KEY', nodeEnv === 'production' ? undefined : 'dev-only-insecure-master-key-change-me');
  if (nodeEnv === 'production' && rawKey.startsWith('dev-only')) throw new Error('CONSPECTUS_MASTER_KEY must be set in production');
  return {
    nodeEnv,
    databaseUrl: env('DATABASE_URL', 'postgres://conspectus:conspectus-dev@postgres:5432/conspectus'),
    redisUrl: env('REDIS_URL', 'redis://redis:6379'),
    smtpHost: env('SMTP_HOST', 'mailpit'),
    smtpPort: Number(env('SMTP_PORT', '1025')),
    smtpSecure: (process.env.SMTP_SECURE ?? 'false') === 'true',
    smtpUser: process.env.SMTP_USER ?? '',
    smtpPassword: process.env.SMTP_PASSWORD ?? '',
    smtpRequireTls: (process.env.SMTP_REQUIRE_TLS ?? 'true') !== 'false',
    mailFrom: env('MAIL_FROM', 'Conspectus <no-reply@conspectus.localhost>'),
    publicBaseUrl: env('PUBLIC_BASE_URL', 'http://conspectus.localhost:8080'),
    masterKey: createHash('sha256').update(rawKey).digest(),
    maxConcurrentEvents: Number(env('MAX_CONCURRENT_EVENTS', '2')),
    devFastLifecycle: nodeEnv !== 'production' && env('DEV_FAST_LIFECYCLE', 'false') === 'true',
    composeProject: env('COMPOSE_PROJECT', 'conspectus'),
    eventDbImage: env('EVENT_DB_IMAGE', 'conspectus/postgis:dev'),
    eventWorkerImage: env('EVENT_WORKER_IMAGE', 'conspectus/app:dev'),
    orchestratorIntervalMs: Number(env('ORCHESTRATOR_INTERVAL_MS', '2000')),
    appReview: appReviewFrom(process.env),
    beta: {
      maxLiveSeconds: Number(env('BETA_MAX_LIVE_HOURS', '72')) * 3600,
      maxDevicesPerEvent: Number(env('BETA_MAX_DEVICES_PER_EVENT', '100')),
      maxOverlappingEventsPerAccount: Number(env('BETA_EVENTS_PER_ACCOUNT', '1')),
    },
    ingestLimits: {
      perDevicePer10s: Number(env('INGEST_DEVICE_MSGS_PER_10S', '300')),
      perEventPer10s: Number(env('INGEST_EVENT_MSGS_PER_10S', '3000')),
    },
  };
}

/** App Store review access, only when a valid address and a six-digit code are both configured. */
export function appReviewFrom(e: Record<string, string | undefined>): { email: string; code: string } | null {
  const email = (e.APP_REVIEW_EMAIL ?? '').trim().toLowerCase();
  const code = (e.APP_REVIEW_CODE ?? '').trim();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !/^\d{6}$/.test(code)) return null;
  return { email, code };
}
