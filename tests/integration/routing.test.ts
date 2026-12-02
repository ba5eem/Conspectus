import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import WebSocket from 'ws';
import { connectAsync } from 'mqtt';
import { client, destroyAll, login, readCode, requestCode, uniq, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Traefik routing and TLS (ADR 0011): app host, event subdomains, TLS for HTTPS/WSS/MQTTS, headers, cookies. */
const HTTP = new URL(process.env.PROXY_HTTP_URL ?? 'http://traefik:8080');
const HTTPS = new URL(process.env.PROXY_HTTPS_URL ?? 'https://traefik:8443');
const MQTTS = process.env.MQTTS_URL ?? 'mqtts://traefik:8883';
const CA_FILE = process.env.TLS_CA_FILE ?? '/run/certs/ca.crt';
const hasCa = existsSync(CA_FILE);
const ca = hasCa ? readFileSync(CA_FILE) : undefined;
const BASE = 'conspectus.localhost';

interface Res { status: number; headers: http.IncomingHttpHeaders; body: any; cert?: tls.PeerCertificate }

/** Request through Traefik with a chosen Host (and SNI for TLS), like a browser resolving *.conspectus.localhost. */
function proxied(opts: { host: string; path: string; method?: string; headers?: Record<string, string>; body?: unknown; secure?: boolean }): Promise<Res> {
  const secure = opts.secure ?? false;
  const target = secure ? HTTPS : HTTP;
  const port = Number(target.port);
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  const reqOpts: https.RequestOptions = {
    hostname: target.hostname, port, path: opts.path, method: opts.method ?? 'GET',
    headers: { host: `${opts.host}:${secure ? 8443 : 8080}`, ...(payload ? { 'content-type': 'application/json' } : {}), ...opts.headers },
    ...(secure ? { servername: opts.host, ca, rejectUnauthorized: true } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(reqOpts, (res) => {
      const cert = secure ? (res.socket as tls.TLSSocket).getPeerCertificate() : undefined;
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let body: any = data;
        try { body = JSON.parse(data); } catch { /* text */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, cert });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('Traefik routing and TLS', () => {
  let c: Client;
  let cookie: string;
  let ev: any;
  let token: string;
  const msg = (id: string) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97 });
  const stored = async (dev: string) => (await c.get(`/api/events/${ev.id}/telemetry?device=${dev}&limit=500`)).body.messages.map((m: any) => m.messageId);

  beforeAll(async () => {
    cookie = await login('routing@example.test');
    c = client(cookie);
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'routing', slug: uniq('route'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'r1' })).body.device.token;
  });
  afterAll(async () => { await destroyAll(c); });

  it('serves the app host through Traefik with security headers', async () => {
    const r = await proxied({ host: BASE, path: '/healthz' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ok');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    const page = await proxied({ host: BASE, path: '/app' });
    expect(page.status).toBe(200);
    expect(String(page.body)).toContain('<div id="root">');
  });

  it('event details advertise the event host for every transport', async () => {
    const d = (await c.get(`/api/events/${ev.id}`)).body.event;
    expect(d.eventUrl).toBe(`http://${ev.slug}.${BASE}:8080`);
    expect(d.ingestUrl).toBe(`http://${ev.slug}.${BASE}:8080/api/v1/telemetry`);
    expect(d.websocketUrl).toBe(`ws://${ev.slug}.${BASE}:8080/api/v1/ws`);
    expect(d.mqtt.tlsUrl).toBe(`mqtts://${ev.slug}.${BASE}:8883`);
  });

  it('event host: ingestion works, "/" redirects to the dashboard, control-plane routes are absent', async () => {
    const host = `${ev.slug}.${BASE}`;
    const ok = await proxied({ host, path: '/api/v1/telemetry', method: 'POST', headers: { authorization: `Bearer ${token}` }, body: msg('host-1') });
    expect(ok.status).toBe(200);
    expect(ok.body.accepted).toBe(1);
    expect(await stored('r1')).toContain('host-1');

    const home = await proxied({ host, path: '/' });
    expect(home.status).toBe(302);
    expect(home.headers.location).toBe(`http://${BASE}:8080/app/e/${ev.slug}`);
    expect((await c.get(`/api/events/by-slug/${ev.slug}`)).body.id).toBe(ev.id);

    for (const path of ['/api/auth/me', '/api/events', `/api/events/${ev.id}/state`, '/app', '/login', `/api/v1/ingest/${ev.slug}/telemetry`]) {
      const r = await proxied({ host, path, headers: { cookie } });
      expect(r.status, path).toBe(404);
    }
    // Wrong token on the event host, and another event's slug as host, are refused like the path form.
    expect((await proxied({ host, path: '/api/v1/telemetry', method: 'POST', headers: { authorization: 'Bearer cxd_wrong' }, body: msg('x') })).status).toBe(401);
    expect((await proxied({ host: `no-such-event.${BASE}`, path: '/api/v1/telemetry', method: 'POST', headers: { authorization: `Bearer ${token}` }, body: msg('x') })).status).toBe(404);
  });

  it('reserved and nested subdomains are 404; the slug lookup is owner-only', async () => {
    expect((await proxied({ host: `www.${BASE}`, path: '/' })).status).toBe(404);
    expect((await proxied({ host: `a.${ev.slug}.${BASE}`, path: '/api/v1/telemetry', method: 'POST', body: {} })).status).toBe(404);
    const other = client(await login('routing-other@example.test'));
    expect((await other.get(`/api/events/by-slug/${ev.slug}`)).status).toBe(404);
  });

  it('the session cookie set through Traefik is host-only, so browsers never send it to event hosts', async () => {
    const email = 'routing-cookie@example.test';
    const t = Date.now();
    expect((await requestCode(email)).status).toBe(202);
    const code = await readCode(email, t);
    const v = await proxied({ host: BASE, path: '/api/auth/verify', method: 'POST', body: { email, code } });
    expect(v.status).toBe(200);
    const setCookie = String(v.headers['set-cookie']?.[0] ?? '');
    expect(setCookie).toMatch(/^cx_session=/);
    expect(setCookie).not.toMatch(/domain=/i);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });

  it.skipIf(!hasCa)('HTTPS: trusted wildcard certificate for the app and event hosts, TLS 1.2+', async () => {
    const app = await proxied({ host: BASE, path: '/healthz', secure: true });
    expect(app.status).toBe(200);
    expect(app.cert?.subjectaltname).toContain(`DNS:*.${BASE}`);
    const evh = await proxied({ host: `${ev.slug}.${BASE}`, path: '/api/v1/telemetry', method: 'POST', secure: true, headers: { authorization: `Bearer ${token}` }, body: msg('tls-1') });
    expect(evh.status).toBe(200);
    expect(evh.body.accepted).toBe(1);
    // TLS 1.1 is refused.
    await expect(new Promise((resolve, reject) => {
      const s = tls.connect({ host: HTTPS.hostname, port: Number(HTTPS.port), servername: BASE, ca, maxVersion: 'TLSv1.1', minVersion: 'TLSv1' }, () => resolve(s.getProtocol()));
      s.on('error', reject);
    })).rejects.toThrow();
  });

  it.skipIf(!hasCa)('WSS on the event host and MQTTS through Traefik stay up past 60 s idle', async () => {
    const host = `${ev.slug}.${BASE}`;
    const ws = new WebSocket(`wss://${HTTPS.hostname}:${HTTPS.port}/api/v1/ws`, {
      headers: { host: `${host}:8443`, authorization: `Bearer ${token}` }, servername: host, ca,
    } as WebSocket.ClientOptions & { servername: string });
    const frames: any[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(d.toString())));
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); ws.once('unexpected-response', (_q, r) => rej(new Error(`HTTP ${r.statusCode}`))); });
    const until = async (pred: (f: any) => boolean) => {
      for (let i = 0; i < 200; i++) { const f = frames.find(pred); if (f) return f; await new Promise((r) => setTimeout(r, 50)); }
      throw new Error('frame not received');
    };
    expect((await until((f) => f.type === 'ready')).device_id).toBe('r1');

    const m = await connectAsync(MQTTS, { username: ev.slug, password: token, clientId: uniq('rt'), servername: host, ca, reconnectPeriod: 0, keepalive: 120, connectTimeout: 5000 });
    let mqttClosed = false;
    m.on('close', () => { mqttClosed = true; });

    await new Promise((r) => setTimeout(r, 65_000)); // longer than Traefik v3's default 60 s read timeout

    expect(ws.readyState).toBe(WebSocket.OPEN);
    ws.send(JSON.stringify({ type: 'telemetry', ref: 'late', messages: [msg('wss-idle-1')] }));
    expect((await until((f) => f.ref === 'late')).accepted).toBe(1);
    expect(mqttClosed).toBe(false);
    await m.publishAsync(`conspectus/v1/${ev.slug}/devices/r1/telemetry`, JSON.stringify(msg('mqtts-idle-1')), { qos: 1 });
    expect(await stored('r1')).toEqual(expect.arrayContaining(['wss-idle-1', 'mqtts-idle-1']));
    ws.close();
    await m.endAsync();
  }, 120_000);
});
