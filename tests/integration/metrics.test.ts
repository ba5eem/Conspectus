import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/**
 * Prometheus metrics (ADR 0025): internal endpoints on the control network, counts only, no event
 * identities, emails or research data in any series, and nothing reachable through the proxy.
 */
const API_METRICS = process.env.API_METRICS_URL ?? 'http://api:9464/metrics';
const ORCH_METRICS = process.env.ORCHESTRATOR_METRICS_URL ?? 'http://orchestrator:3001/metrics';
const TRAEFIK_METRICS = process.env.TRAEFIK_METRICS_URL ?? 'http://traefik:8082/metrics';
const PROXY = process.env.PROXY_HTTP_URL ?? 'http://traefik:8080';
const OWNER = 'metrics-owner@example.test';

async function scrape(url: string): Promise<string> {
  const r = await fetch(url);
  expect(r.status, url).toBe(200);
  expect(r.headers.get('content-type')).toMatch(/^text\/plain; version=0\.0\.4/);
  return r.text();
}
/** Sum of every sample of `name` whose labels include all of `labels`. */
function value(text: string, name: string, labels: Record<string, string> = {}): number {
  let sum = 0;
  for (const line of text.split('\n')) {
    if (!line.startsWith(name) || line.startsWith('#')) continue;
    const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{.*\})? (\S+)$/);
    if (!m || m[1] !== name) continue;
    if (Object.entries(labels).every(([k, v]) => (m[2] ?? '').includes(`${k}="${v}"`))) sum += Number(m[3]);
  }
  return sum;
}

describe('prometheus metrics', () => {
  let owner: Client;
  let ev: any;
  let before: string;

  beforeAll(async () => {
    owner = client(await login(OWNER));
    await destroyAll(owner);
    const r = await owner.post('/api/events', { name: 'Metrics', slug: uniq('met'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await owner.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'reading', type: 'number', min: 0, max: 100 }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const d = (await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'met-1' })).body.device;
    before = await scrape(API_METRICS);
    const now = () => new Date().toISOString();
    const msgs = Array.from({ length: 4 }, (_, i) => ({ message_id: `m${i}`, timestamp: now(), lat: 1, lon: 2, reading: 65.4321 }));
    expect((await ingest(ev.slug, d.token, { messages: msgs })).body.accepted).toBe(4);
    expect((await ingest(ev.slug, d.token, { messages: [msgs[0], { message_id: 'bad', timestamp: now(), lat: 1, lon: 2, reading: 1000 }] })).body).toMatchObject({ duplicates: 1, rejected: 1 });
  });
  afterAll(async () => { await destroyAll(owner); });

  it('API: ingestion counters by protocol and result, HTTP by route pattern, lifecycle gauges', async () => {
    const text = await scrape(API_METRICS);
    const delta = (result: string) => value(text, 'conspectus_ingest_messages_total', { protocol: 'rest', result }) - value(before, 'conspectus_ingest_messages_total', { protocol: 'rest', result });
    expect(delta('accepted')).toBe(4);
    expect(delta('duplicate')).toBe(1);
    expect(delta('rejected')).toBe(1);
    expect(value(text, 'conspectus_http_requests_total', { method: 'POST', route: '/api/v1/ingest/:slug/telemetry', status: '2xx' })).toBeGreaterThanOrEqual(2);
    expect(value(text, 'conspectus_http_request_duration_seconds_count', { method: 'POST', route: '/api/v1/ingest/:slug/telemetry' })).toBeGreaterThanOrEqual(2);
    expect(value(text, 'conspectus_events', { kind: 'researcher', state: ev.state })).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_events_holding_capacity')).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_event_capacity')).toBeGreaterThanOrEqual(1);
    expect(text).toMatch(/^conspectus_telemetry_backlog \d+$/m);
    // Per-event figures are cached for 10 s (a scrape just before the event went live may be cached).
    const fresh = await waitFor(async () => { const t = await scrape(API_METRICS); return value(t, 'conspectus_event_db_bytes') > 1_000_000 ? t : null; }, 20_000, 1000, 'event figures');
    expect(value(fresh, 'conspectus_event_dbs_unreachable')).toBe(0);
    expect(value(text, 'conspectus_api_process_resident_memory_bytes')).toBeGreaterThan(10_000_000);
    expect(text).toMatch(/^conspectus_mqtt_clients \d+$/m);
  });

  it('orchestrator: lifecycle timings and per-component container figures', async () => {
    const text = await scrape(ORCH_METRICS);
    expect(value(text, 'conspectus_event_provision_seconds_count')).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_lifecycle_operations_total', { operation: 'provision', outcome: 'success' })).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_container_memory_bytes', { component: 'api' })).toBeGreaterThan(10_000_000);
    expect(value(text, 'conspectus_containers_running', { component: 'event-db' })).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_containers_running', { component: 'event-worker' })).toBeGreaterThanOrEqual(1);
    expect(value(text, 'conspectus_host_disk_total_bytes')).toBeGreaterThan(0);
  });

  it('traefik exposes entrypoint metrics on its internal port', async () => {
    await fetch(`${PROXY}/healthz`); // request counters appear after the first request
    const r = await fetch(TRAEFIK_METRICS);
    expect(r.status).toBe(200);
    expect(await r.text()).toMatch(/^traefik_entrypoint_requests_total\{/m);
  });

  it('no series carries an event identity, email or research value', async () => {
    const all = (await scrape(API_METRICS)) + (await scrape(ORCH_METRICS));
    for (const s of [ev.slug, ev.id, ev.short_id, OWNER, 'met-1', '65.4321'].filter(Boolean)) expect(all, s).not.toContain(s);
  });

  it('metrics are not served on the public API port or through the proxy', async () => {
    for (const base of [API, PROXY]) {
      const r = await fetch(`${base}/metrics`);
      expect(await r.text(), base).not.toContain('# TYPE');
    }
  });
});
