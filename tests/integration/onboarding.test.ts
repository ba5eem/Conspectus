import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { API, client, destroyAll, dockerExec, ingest, login, resourceNamesFor, uniq, waitForState, type Client } from '../helpers.ts';

/** Device onboarding (S22, ADR 0028): enrollment tokens, provisioning codes, ping, diagnostics, OpenAPI contract. */
const SCHEMA = { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', unit: '°C', min: -40, max: 85 }, { name: 'mode', type: 'string', enum: ['A', 'B'] }], mapping: { latitude: 'lat', longitude: 'lon' } };

const post = (path: string, token: string | null, body: unknown) => fetch(`${API}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json() as any }));
const get = (path: string, token: string | null) => fetch(`${API}${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  .then(async (r) => ({ status: r.status, body: await r.json() as any }));

/** Minimal JSON-schema checker for the contract test: required keys and primitive types (with $ref). */
function conforms(doc: any, schema: any, value: any, path = '$'): string[] {
  if (schema.$ref) schema = schema.$ref.split('/').slice(1).reduce((o: any, k: string) => o[k], doc);
  const errs: string[] = [];
  const t = schema.type;
  const typeOf = (v: any) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if (t) {
    const ok = (Array.isArray(t) ? t : [t]).some((x: string) => x === typeOf(value) || (x === 'number' && typeof value === 'number'));
    if (!ok) return [`${path}: expected ${t}, got ${typeOf(value)}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: ${value} not in enum`);
  if (schema.const !== undefined && value !== schema.const) errs.push(`${path}: expected ${schema.const}`);
  for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}: missing ${k}`);
  for (const [k, s] of Object.entries(schema.properties ?? {})) if (value && k in value) errs.push(...conforms(doc, s, value[k], `${path}.${k}`));
  if (schema.items && Array.isArray(value)) value.forEach((v: any, i: number) => errs.push(...conforms(doc, schema.items, v, `${path}[${i}]`)));
  return errs;
}

describe('device onboarding', () => {
  let c: Client;
  let ev: any;
  let groupId: string;
  beforeAll(async () => {
    // Test-only: clear enrollment limiter windows left by a previous run (the abuse test fills them).
    const r0 = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379');
    const keys = await r0.keys('rl:enroll:*');
    if (keys.length) await r0.del(...keys);
    r0.disconnect();
    c = client(await login('onboarding@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Onboarding', slug: uniq('onb'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await c.put(`/api/events/${ev.id}/schema`, SCHEMA);
    groupId = (await c.post(`/api/events/${ev.id}/groups`, { name: 'Field kit' })).body.group.id;
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('enrollment tokens register up to their device limit, into their group, and the device token works', async () => {
    const t = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'Field batch', maxDevices: 2, expiresInHours: 2, groupId });
    expect(t.status).toBe(201);
    expect(t.body.secret).toMatch(/^cxe_/);
    expect(t.body.token).toMatchObject({ maxDevices: 2, used: 0, usable: true, purpose: 'enrollment' });
    const e1 = await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'enrolled-1', name: 'Buoy 1' });
    expect(e1.status).toBe(201);
    expect(e1.body.token).toMatch(/^cxd_/);
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'enrolled-1' })).body.error).toBe('device_exists');
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'enrolled-2' })).status).toBe(201);
    const third = await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'enrolled-3' });
    expect(third).toMatchObject({ status: 409, body: { error: 'token_exhausted' } });
    // The failed duplicate didn't consume a slot (2 used, not 3).
    const list = (await c.get(`/api/events/${ev.id}/enrollment-tokens`)).body.tokens;
    expect(list[0]).toMatchObject({ used: 2, usable: false });
    const devs = (await c.get(`/api/events/${ev.id}/devices`)).body.devices;
    expect(devs.find((d: any) => d.deviceId === 'enrolled-1').groups).toEqual(['Field kit']);
    expect((await ingest(ev.slug, e1.body.token, { message_id: 'm1', timestamp: new Date().toISOString(), temp: 20 })).body.accepted).toBe(1);
  });

  it('refuses invalid, revoked and expired tokens; observers cannot manage tokens', async () => {
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, null, { deviceId: 'x' })).status).toBe(401);
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, 'cxe_nope', { deviceId: 'x' })).status).toBe(401);
    const t = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'Short', maxDevices: 5 });
    expect((await c.post(`/api/events/${ev.id}/enrollment-tokens/${t.body.token.id}/revoke`)).body.token.usable).toBe(false);
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'x' })).body.error).toBe('token_revoked');
    const t2 = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'Expiring', maxDevices: 5 });
    const names = await resourceNamesFor(ev.id);
    await dockerExec(names.db, ['psql', '-U', 'event', '-d', 'event', '-c', `UPDATE enrollment_tokens SET expires_at = now() - interval '1 second' WHERE id = '${t2.body.token.id}'`]);
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t2.body.secret, { deviceId: 'x' })).body.error).toBe('token_expired');
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t2.body.secret, { deviceId: 'bad id with spaces' })).status).toBe(400);
    // Observer: read-only, no tokens.
    await c.post(`/api/events/${ev.id}/members`, { email: 'onboarding-observer@example.test', role: 'observer' });
    const obs = client(await login('onboarding-observer@example.test'));
    expect((await obs.get(`/api/events/${ev.id}/enrollment-tokens`)).status).toBe(403);
    expect((await obs.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'x', maxDevices: 1 })).status).toBe(403);
  });

  it('QR provisioning codes are single-device and short-lived and contain no device token', async () => {
    const p = await c.post(`/api/events/${ev.id}/provisioning-codes`, { expiresInMinutes: 15 });
    expect(p.status).toBe(201);
    expect(p.body.payload).toMatchObject({ v: 1, kind: 'conspectus-provisioning', event: ev.slug });
    expect(p.body.payload.code).toMatch(/^cxp_/);
    expect(JSON.stringify(p.body)).not.toMatch(/cxd_/);
    expect(new Date(p.body.payload.expires).getTime() - Date.now()).toBeLessThanOrEqual(15 * 60_000 + 5000);
    expect((await post(new URL(p.body.payload.enroll).pathname.replace('/api/v1/enroll', `/api/v1/ingest/${ev.slug}/enroll`), p.body.payload.code, { deviceId: 'qr-1' })).status).toBe(201);
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, p.body.payload.code, { deviceId: 'qr-2' })).body.error).toBe('token_exhausted');
  });

  it('ping tests a device token without storing data; diagnostics explain failures', async () => {
    const d = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'diag-1' });
    const ok = await get(`/api/v1/ingest/${ev.slug}/ping`, d.body.device.token);
    expect(ok).toMatchObject({ status: 200, body: { ok: true, device_id: 'diag-1', event: ev.slug } });
    const before = (await c.get(`/api/events/${ev.id}/telemetry?device=diag-1`)).body.messages.length;
    expect(before).toBe(0);
    await c.post(`/api/events/${ev.id}/devices/diag-1/rotate`);
    expect((await get(`/api/v1/ingest/${ev.slug}/ping`, d.body.device.token)).status).toBe(401); // old token
    await ingest(ev.slug, 'cxd_unknown-token', { message_id: 'x', timestamp: new Date().toISOString() });
    const diag = (await c.get(`/api/events/${ev.id}/devices/diag-1/connectivity`)).body;
    expect(diag.lastSuccessByProtocol.ping).toBeTruthy();
    expect(diag.lastFailure).toMatchObject({ reason: 'revoked_token', protocol: 'ping' });
    expect(diag.hints.join(' ')).toMatch(/revoked or rotated token/);
    const failures = (await c.get(`/api/events/${ev.id}/connectivity`)).body.recentAuthFailures;
    expect(failures.some((f: any) => f.reason === 'unknown_token' && f.protocol === 'rest')).toBe(true);
    expect(JSON.stringify(failures)).not.toMatch(/cxd_/); // tokens are never recorded
  });

  it('OpenAPI: event-specific document (authenticated) and public endpoint-only document; responses conform', async () => {
    const doc = (await c.get(`/api/events/${ev.id}/openapi.json`)).body;
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers[0].url).toContain(ev.slug);
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/api/v1/telemetry', '/api/v1/ping', '/api/v1/enroll', '/api/v1/ws']));
    expect(doc.components.schemas.Message.properties.temp).toMatchObject({ type: 'number', minimum: -40, maximum: 85 });
    expect(doc.components.schemas.Message.properties.mode.enum).toEqual(['A', 'B']);
    const pub = (await get(`/api/v1/ingest/${ev.slug}/openapi.json`, null)).body;
    expect(pub.components.schemas.Message.properties.temp).toBeUndefined(); // field names stay private
    // Contract: live responses match the documented schemas.
    const d = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'contract-1' });
    const ing = await ingest(ev.slug, d.body.device.token, [{ message_id: 'c1', timestamp: new Date().toISOString(), temp: 21 }, { message_id: 'c2', timestamp: 'nope' }]);
    expect(conforms(doc, doc.paths['/api/v1/telemetry'].post.responses[200].content['application/json'].schema, ing.body)).toEqual([]);
    const ping = await get(`/api/v1/ingest/${ev.slug}/ping`, d.body.device.token);
    expect(conforms(doc, doc.paths['/api/v1/ping'].get.responses[200].content['application/json'].schema, ping.body)).toEqual([]);
    const bad = await ingest(ev.slug, 'cxd_x', { message_id: 'x', timestamp: new Date().toISOString() });
    expect(conforms(doc, { $ref: '#/components/schemas/Error' }, bad.body)).toEqual([]);
    const t = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'Contract', maxDevices: 1 });
    const en = await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'contract-2' });
    expect(conforms(doc, doc.paths['/api/v1/enroll'].post.responses[201].content['application/json'].schema, en.body)).toEqual([]);
  });

  it('enrollment is rate-limited per address (the device cap is shared with registration, see beta-limits)', async () => {
    const t = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'Abuse', maxDevices: 100 });
    let last: any;
    for (let i = 0; i < 31; i++) last = await post(`/api/v1/ingest/${ev.slug}/enroll`, 'cxe_wrong', { deviceId: `abuse-${i}` });
    expect(last.status).toBe(429);
    expect(last.body.error).toBe('rate_limited');
    expect((await post(`/api/v1/ingest/${ev.slug}/enroll`, t.body.secret, { deviceId: 'after-limit' })).status).toBe(429);
  });
});
