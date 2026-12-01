import { describe, expect, it } from 'vitest';
import { classifyHost, eventBaseUrl, rewriteForHost, NOT_FOUND_PATH, EVENT_HOME_PATH, ProxyTrust } from '../../apps/api/src/hosts.ts';

const BASE = 'conspectus.localhost';

describe('host routing (ADR 0011)', () => {
  it('classifies app, event and invalid hosts', () => {
    expect(classifyHost('conspectus.localhost:8080', BASE)).toEqual({ kind: 'app' });
    expect(classifyHost('CONSPECTUS.localhost.', BASE)).toEqual({ kind: 'app' });
    expect(classifyHost('api:3000', BASE)).toEqual({ kind: 'app' });
    expect(classifyHost(undefined, BASE)).toEqual({ kind: 'app' });
    expect(classifyHost('[::1]:8080', BASE)).toEqual({ kind: 'app' });
    expect(classifyHost('coastal-2026.conspectus.localhost:8443', BASE)).toEqual({ kind: 'event', slug: 'coastal-2026' });
    expect(classifyHost('www.conspectus.localhost', BASE)).toEqual({ kind: 'invalid' }); // reserved
    expect(classifyHost('a.b.conspectus.localhost', BASE)).toEqual({ kind: 'invalid' }); // nested
    expect(classifyHost('Bad_Slug.conspectus.localhost', BASE)).toEqual({ kind: 'invalid' });
    expect(classifyHost('evilconspectus.localhost', BASE)).toEqual({ kind: 'app' }); // not a subdomain
  });

  it('maps event-host paths onto ingestion routes and 404s everything else', () => {
    const ev = { kind: 'event', slug: 'coastal' } as const;
    expect(rewriteForHost('/', ev)).toBe(`${EVENT_HOME_PATH}/coastal`);
    expect(rewriteForHost('/api/v1/telemetry', ev)).toBe('/api/v1/ingest/coastal/telemetry');
    expect(rewriteForHost('/api/v1/telemetry?x=1', ev)).toBe('/api/v1/ingest/coastal/telemetry?x=1');
    expect(rewriteForHost('/api/v1/ws', ev)).toBe('/api/v1/ingest/coastal/ws');
    expect(rewriteForHost('/api/v1/lorawan/chirpstack?event=up', ev)).toBe('/api/v1/ingest/coastal/lorawan/chirpstack?event=up');
    expect(rewriteForHost('/api/v1/lorawan/other', ev)).toBe(NOT_FOUND_PATH);
    for (const p of ['/api/auth/me', '/api/events', '/app', '/api/v1/ingest/other/telemetry', '/index.html', '/api/v1/telemetry/', '//api/v1/telemetry']) {
      expect(rewriteForHost(p, ev)).toBe(NOT_FOUND_PATH);
    }
    expect(rewriteForHost('/anything', { kind: 'invalid' })).toBe(NOT_FOUND_PATH);
    expect(rewriteForHost('/api/events?x', { kind: 'app' })).toBe('/api/events?x');
  });

  it('builds event URLs from the public base URL', () => {
    expect(eventBaseUrl('http://conspectus.localhost:8080', 'coastal')).toBe('http://coastal.conspectus.localhost:8080');
    expect(eventBaseUrl('https://conspectus.cyclebyte.dev', 'coastal')).toBe('https://coastal.conspectus.cyclebyte.dev');
  });

  it('trusts X-Forwarded-For only from configured proxy addresses', async () => {
    const t = new ProxyTrust(['10.0.0.5']);
    await t.refresh();
    expect(t.trusts('10.0.0.5')).toBe(true);
    expect(t.trusts('::ffff:10.0.0.5')).toBe(true);
    expect(t.trusts('10.0.0.6')).toBe(false);
    const none = new ProxyTrust([]);
    await none.refresh();
    expect(none.trusts('10.0.0.5')).toBe(false);
  });
});
