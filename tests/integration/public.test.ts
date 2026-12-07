import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { networkInterfaces } from 'node:os';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import WebSocket from 'ws';
import { connectAsync } from 'mqtt';
import { API, client, destroyAll, dockerExec, eventPsql, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Public read-only events and IP allowlists (ADR 0018). */
const myIp = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)!.address;
const MQTT = process.env.MQTT_URL ?? 'mqtt://api:1883';
const MQTTS = process.env.MQTTS_URL ?? 'mqtts://traefik:8883';
const CA = process.env.TLS_CA_FILE ?? '/run/certs/ca.crt';
const PROXY = new URL(process.env.PROXY_HTTP_URL ?? 'http://traefik:8080');
const anon = async (path: string, headers: Record<string, string> = {}) => { const r = await fetch(`${API}${path}`, { headers }); return { status: r.status, headers: r.headers, body: (await r.json().catch(() => ({}))) as any }; };

describe('public events and IP allowlists', () => {
  let owner: Client;
  let ev: any;
  let token: string;
  const setAccess = (b: object) => owner.patch(`/api/events/${ev.id}/visibility`, b);

  beforeAll(async () => {
    owner = client(await login('public-owner@example.test'));
    await destroyAll(owner);
    const r = await owner.post('/api/events', { name: 'Open beach survey', slug: uniq('pub'), description: 'Public test', startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await owner.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', unit: '°C' }, { name: 'secret', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    token = (await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'pub-1', name: 'Buoy one' })).body.device.token;
    await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'manual-1', latitude: 10.5, longitude: 124 });
    await owner.post(`/api/events/${ev.id}/rules`, { name: 'secret high', field: 'secret', op: '>', threshold: 5 });
    await owner.post(`/api/events/${ev.id}/rules`, { name: 'warm', field: 'temp', op: '>', threshold: 30 });
    expect((await ingest(ev.slug, token, { message_id: 'p1', timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9, temp: 31, secret: 9 })).body.accepted).toBe(1);
    await waitFor(async () => (await owner.get(`/api/events/${ev.id}/alerts`)).body.alerts.length >= 2, 15_000, 200, 'alerts');
  });
  afterAll(async () => {
    await setAccess({ dashboardCidrs: [], ingestCidrs: [] }).catch(() => {});
    await destroyAll(owner);
  });

  it('events are private by default: the public API knows nothing about them', async () => {
    expect((await owner.get(`/api/events/${ev.id}`)).body.event).toMatchObject({ visibility: 'private', access: { dashboardCidrs: [], ingestCidrs: [] } });
    expect((await anon(`/api/public/events/${ev.slug}`)).status).toBe(404);
    expect((await anon(`/api/public/events/${ev.slug}/state`)).status).toBe(404);
  });

  it('a public event shows only what the owner disclosed', async () => {
    const r = await setAccess({ visibility: 'public', public: { fields: ['temp'], alerts: true } });
    expect(r.status).toBe(200);
    expect(r.body.disclosure.join(' ')).toMatch(/Latest values of: temp/);
    const meta = await anon(`/api/public/events/${ev.slug}`);
    expect(meta.status).toBe(200);
    expect(meta.headers.get('x-robots-tag')).toBe('noindex');
    expect(meta.body).toMatchObject({ event: { name: 'Open beach survey', slug: ev.slug }, shows: { fields: [{ name: 'temp', unit: '°C' }], alerts: true } });
    const st = (await anon(`/api/public/events/${ev.slug}/state`)).body;
    const d = st.devices.find((x: any) => x.deviceId === 'pub-1');
    expect(d).toMatchObject({ name: 'Buoy one', position: { lat: 10.3, lon: 123.9 }, values: { temp: 31 } });
    expect(d.values.secret).toBeUndefined();
    expect(d.values.lat).toBeUndefined();
    expect(st.devices.find((x: any) => x.deviceId === 'manual-1').position).toBeNull(); // manual locations are configuration
    const msgs = st.alerts.map((a: any) => a.message);
    expect(msgs).toContain('Threshold alert on pub-1'); // rule on a hidden field: no value disclosed
    expect(msgs.some((m: string) => /temp = 31/.test(m))).toBe(true);
    expect(JSON.stringify([meta.body, st])).not.toMatch(/cxd_|secret = 9|"secret"/);
    // Nothing else is reachable anonymously.
    for (const p of [`/api/events/${ev.id}`, `/api/events/${ev.id}/state`, `/api/events/${ev.id}/export.csv`, `/api/events/${ev.id}/devices`]) expect((await anon(p)).status, p).toBe(401);
    // Event host "/" opens the public page.
    const home = await new Promise<{ status: number; location?: string }>((res, rej) => {
      http.get({ hostname: PROXY.hostname, port: PROXY.port, path: '/', headers: { host: `${ev.slug}.conspectus.localhost:8080` } }, (r) => { r.resume(); res({ status: r.statusCode ?? 0, location: r.headers.location }); }).on('error', rej);
    });
    expect(home).toEqual({ status: 302, location: `http://conspectus.localhost:8080/p/${ev.slug}` });
  });

  it('public alerts follow the disclosure policy through field-selection and rule changes (#57)', async () => {
    const text = async () => JSON.stringify((await anon(`/api/public/events/${ev.slug}/state`)).body.alerts);
    let t = await text();
    expect(t).not.toMatch(/secret high|warm|rule/); // rule names never shown
    const rules = (await owner.get(`/api/events/${ev.id}/rules`)).body.rules;
    const warm = rules.find((r: any) => r.name === 'warm');
    expect((await owner.patch(`/api/events/${ev.id}/rules/${warm.id}`, { name: 'staff-only codename' })).status).toBe(200);
    // A rule that later watches another field does not re-label the alert it already raised: the public page
    // reads the field recorded on the alert. (The API cannot change a rule's field; this covers future edits.)
    await eventPsql(ev.id, `UPDATE alert_rules SET field = 'secret' WHERE id = '${warm.id}'`);
    t = await text();
    expect(t).not.toMatch(/codename/);
    expect(t).toMatch(/temp = 31/);
    expect(t).not.toMatch(/secret = /);
    // Withdrawing the field from the public selection hides its values at once.
    await setAccess({ public: { fields: [], alerts: true } });
    t = await text();
    expect(t).not.toMatch(/= 31|= 9/);
    expect(t).toMatch(/Threshold alert on pub-1/);
    await setAccess({ public: { fields: ['temp'], alerts: false } });
    expect((await anon(`/api/public/events/${ev.slug}/state`)).body.alerts).toEqual([]);
    await eventPsql(ev.id, `UPDATE alert_rules SET field = 'temp' WHERE id = '${warm.id}'`);
    await setAccess({ public: { fields: ['temp'], alerts: true } });
  });

  it('public responses are never stored by shared caches, including refusals (#61)', async () => {
    const paths = [`/api/public/events/${ev.slug}`, `/api/public/events/${ev.slug}/state`];
    for (const p of paths) expect((await anon(p)).headers.get('cache-control'), p).toBe('private, no-store');
    await setAccess({ visibility: 'private' });
    for (const p of paths) {
      const r = await anon(p);
      expect(r.status).toBe(404);
      expect(r.headers.get('cache-control'), p).toBe('private, no-store');
    }
    await setAccess({ visibility: 'public' });
    expect((await anon(paths[0])).status).toBe(200);
  });

  it('only the owner changes visibility and restrictions; input is validated and lockouts are refused', async () => {
    await owner.post(`/api/events/${ev.id}/members`, { email: 'public-admin@example.test', role: 'admin' });
    const admin = client(await login('public-admin@example.test'));
    expect((await admin.patch(`/api/events/${ev.id}/visibility`, { visibility: 'private' })).status).toBe(403);
    expect((await setAccess({ dashboardCidrs: ['not-a-cidr'] })).status).toBe(400);
    expect((await setAccess({ visibility: 'secret' })).status).toBe(400);
    const lock = await setAccess({ dashboardCidrs: ['192.0.2.0/24'] });
    expect(lock.status).toBe(400);
    expect(lock.body).toMatchObject({ error: 'would_lock_you_out', yourIp: myIp });
    const audit = (await owner.get(`/api/events/${ev.id}/audit`)).body.entries;
    expect(audit.some((e: any) => e.action === 'event.access_settings_changed')).toBe(true);
  });

  it('dashboard allowlist: applies to members and the public page; X-Forwarded-For is only trusted from the proxy', async () => {
    const ok = await setAccess({ dashboardCidrs: [`${myIp}/32`] });
    expect(ok.status).toBe(200);
    expect((await owner.get(`/api/events/${ev.id}`)).status).toBe(200);
    // A spoofed X-Forwarded-For sent straight to the API is ignored (the real address is used).
    expect((await anon(`/api/public/events/${ev.slug}`, { 'x-forwarded-for': '192.0.2.9' })).status).toBe(200);
    // Allow only another network: the owner can't save that, so simulate an admin's foreign network via the proxy.
    const viaProxy = (xff: string) => new Promise<number>((res, rej) => {
      http.get({ hostname: PROXY.hostname, port: PROXY.port, path: `/api/public/events/${ev.slug}`, headers: { host: 'conspectus.localhost:8080', 'x-forwarded-for': xff } }, (r) => { r.resume(); res(r.statusCode ?? 0); }).on('error', rej);
    });
    // Traefik appends the real peer, so the API sees the test container's address, not the forged one.
    expect(await viaProxy('192.0.2.9')).toBe(200);
    await setAccess({ dashboardCidrs: [`${myIp}/32`, '198.51.100.0/24'] });
    expect((await owner.get(`/api/events/${ev.id}/state`)).status).toBe(200);
    // A list that excludes this network (set directly, as the API refuses an owner lockout) denies
    // everyone, owner included, on the dashboard API and on the public page.
    const pg = (q: string) => dockerExec('conspectus-postgres-1', ['psql', '-U', 'conspectus', '-d', 'conspectus', '-tAc', q]);
    await pg(`UPDATE events SET dashboard_cidrs = '{198.51.100.0/24}' WHERE id = '${ev.id}'`);
    const denied = await owner.get(`/api/events/${ev.id}/state`);
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('ip_not_allowed');
    expect((await anon(`/api/public/events/${ev.slug}`)).status).toBe(403);
    await pg(`UPDATE events SET dashboard_cidrs = '{}' WHERE id = '${ev.id}'`);
    expect((await owner.get(`/api/events/${ev.id}/state`)).status).toBe(200);
  });

  it('ingestion allowlist: REST, WebSocket, MQTT (direct and through the TLS proxy) and LoRaWAN are refused from other networks', async () => {
    expect((await setAccess({ ingestCidrs: ['198.51.100.0/24'] })).status).toBe(200);
    const msg = (id: string) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9 });
    const rest = await ingest(ev.slug, token, msg('blocked-1'));
    expect(rest.status).toBe(403);
    expect(rest.body.error).toBe('ip_not_allowed');
    const wsStatus = await new Promise<number>((res) => {
      const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/v1/ingest/${ev.slug}/ws`, { headers: { authorization: `Bearer ${token}` } });
      ws.on('unexpected-response', (_q, r) => res(r.statusCode ?? 0));
      ws.on('open', () => { ws.close(); res(101); });
      ws.on('error', () => res(-1));
    });
    expect(wsStatus).toBe(403);
    await expect(connectAsync(MQTT, { username: ev.slug, password: token, reconnectPeriod: 0, connectTimeout: 5000 })).rejects.toThrow(/Not authorized/);
    if (existsSync(CA)) {
      await expect(connectAsync(MQTTS, { username: ev.slug, password: token, reconnectPeriod: 0, connectTimeout: 5000, ca: readFileSync(CA), servername: `${ev.slug}.conspectus.localhost` })).rejects.toThrow(/Not authorized/);
    }
    const integ = (await owner.post(`/api/events/${ev.id}/integrations`, { kind: 'ttn', name: 'ip test' })).body.token;
    const lora = await fetch(`${API}/api/v1/ingest/${ev.slug}/lorawan/ttn`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${integ}` }, body: '{}' });
    expect(lora.status).toBe(403);

    // Allow this network: everything works again, including MQTTS through the proxy (PROXY protocol carries the address).
    await setAccess({ ingestCidrs: [`${myIp}/32`] });
    expect((await ingest(ev.slug, token, msg('allowed-1'))).body.accepted).toBe(1);
    const m = await connectAsync(MQTT, { username: ev.slug, password: token, reconnectPeriod: 0, connectTimeout: 5000 });
    expect(m.connected).toBe(true);
    await m.endAsync();
    if (existsSync(CA)) {
      const s = await connectAsync(MQTTS, { username: ev.slug, password: token, reconnectPeriod: 0, connectTimeout: 5000, ca: readFileSync(CA), servername: `${ev.slug}.conspectus.localhost` });
      expect(s.connected).toBe(true);
      await s.endAsync();
    }
    await setAccess({ ingestCidrs: [] });
  });

  it('making the event private again removes the public page', async () => {
    await setAccess({ visibility: 'private' });
    expect((await anon(`/api/public/events/${ev.slug}`)).status).toBe(404);
  });
});
