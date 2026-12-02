import type { IncomingMessage } from 'node:http';
import { lookup } from 'node:dns/promises';
import { validateSlug } from '#shared/config.ts';

/**
 * Host-based routing (ADR 0011). Traefik sends every host to the API unchanged:
 *   <base>            the app (SPA, control-plane API, legacy path-based ingestion)
 *   <slug>.<base>     an event host: device ingestion and a redirect to the event's dashboard only
 *   anything else     internal names (api, traefik, localhost) behave like the app host
 * The session cookie is host-only (no Domain attribute), so browsers never send it to event hosts,
 * and event hosts don't serve any session-based route anyway.
 */
export type HostRoute = { kind: 'app' } | { kind: 'event'; slug: string } | { kind: 'invalid' };

export const NOT_FOUND_PATH = '/api/__not_found';
export const EVENT_HOME_PATH = '/api/__event_home';

export function baseHostOf(publicBaseUrl: string): string {
  return new URL(publicBaseUrl).hostname.toLowerCase();
}

export function classifyHost(hostHeader: string | undefined, baseHost: string): HostRoute {
  if (!hostHeader) return { kind: 'app' };
  let host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) return { kind: 'app' }; // IPv6 literal
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  if (host === baseHost) return { kind: 'app' };
  if (!host.endsWith(`.${baseHost}`)) return { kind: 'app' };
  const label = host.slice(0, -(baseHost.length + 1));
  if (label.includes('.') || validateSlug(label) !== null) return { kind: 'invalid' };
  return { kind: 'event', slug: label };
}

/** Maps event-host URLs onto the existing routes; everything else on an event host is a 404. */
export function rewriteForHost(url: string, route: HostRoute): string {
  if (route.kind === 'app') return url;
  if (route.kind === 'invalid') return NOT_FOUND_PATH;
  const q = url.indexOf('?');
  const path = q >= 0 ? url.slice(0, q) : url;
  const query = q >= 0 ? url.slice(q) : '';
  const slug = encodeURIComponent(route.slug);
  switch (path) {
    case '/': return `${EVENT_HOME_PATH}/${slug}`;
    case '/api/v1/telemetry': return `/api/v1/ingest/${slug}/telemetry${query}`;
    case '/api/v1/ws': return `/api/v1/ingest/${slug}/ws${query}`;
    case '/api/v1/enroll': return `/api/v1/ingest/${slug}/enroll${query}`;
    case '/api/v1/ping': return `/api/v1/ingest/${slug}/ping${query}`;
    case '/api/v1/openapi.json': return `/api/v1/ingest/${slug}/openapi.json${query}`;
    case '/api/v1/lorawan/ttn': return `/api/v1/ingest/${slug}/lorawan/ttn${query}`;
    case '/api/v1/lorawan/chirpstack': return `/api/v1/ingest/${slug}/lorawan/chirpstack${query}`;
    case '/healthz': return '/healthz';
    default: return NOT_FOUND_PATH;
  }
}

export function makeRewriteUrl(publicBaseUrl: string) {
  const baseHost = baseHostOf(publicBaseUrl);
  return (req: IncomingMessage): string => rewriteForHost(req.url ?? '/', classifyHost(req.headers.host, baseHost));
}

/** Public URL of an event host, e.g. http://coastal.conspectus.localhost:8080 */
export function eventBaseUrl(publicBaseUrl: string, slug: string): string {
  const u = new URL(publicBaseUrl);
  u.hostname = `${slug}.${u.hostname}`;
  return u.origin;
}

/**
 * X-Forwarded-For is trusted only from the reverse proxy (TRUSTED_PROXY_HOSTS, resolved by DNS and
 * refreshed), so per-IP rate limits see the real client while nobody else can spoof it.
 */
export class ProxyTrust {
  private ips = new Set<string>();
  private hosts: string[];
  private timer: NodeJS.Timeout | null = null;
  constructor(hosts: string[]) {
    this.hosts = hosts.filter(Boolean);
  }
  async refresh(): Promise<void> {
    const next = new Set<string>();
    for (const h of this.hosts) {
      if (/^[\d.]+$|:/.test(h)) { next.add(h); continue; }
      try { for (const a of await lookup(h, { all: true })) next.add(a.address); } catch { /* not up yet */ }
    }
    for (const ip of [...next]) next.add(`::ffff:${ip}`);
    if (next.size || !this.ips.size) this.ips = next;
  }
  start(everyMs = 15_000): void {
    if (!this.hosts.length) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), everyMs);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }
  trusts = (address: string): boolean => this.ips.has(address);
}
