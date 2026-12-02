import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { encodeCayenneLpp } from '#shared/lorawan.ts';
import { runSimulation } from '../../services/simulator/src/sim.ts';
import { API, client, destroyAll, login, uniq, waitFor, waitForState, type Client, grantEventQuota, useInternalTier } from '../helpers.ts';
import { chirpstackUplink, ttnUplink } from '../fixtures/lorawan.ts';

/** LoRaWAN network-server webhooks (ADR 0016): TTN and ChirpStack, DevEUI matching, decoders, auth, isolation. */
const EUI1 = '70B3D57ED0051001';
const EUI2 = '70b3d57ed0051002';

async function hook(slug: string, kind: string, token: string | null, body: unknown, query = '') {
  const res = await fetch(`${API}/api/v1/ingest/${slug}/lorawan/${kind}${query}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe('LoRaWAN integrations', () => {
  let c: Client;
  let ev: any;
  let other: any;
  let ttn: { id: string; token: string };
  let cs: { id: string; token: string };
  let lpp: { id: string; token: string };
  const now = () => new Date().toISOString();
  const stored = async (dev: string) => (await c.get(`/api/events/${ev.id}/telemetry?device=${dev}&limit=500`)).body.messages;

  beforeAll(async () => {
    c = client(await login('lorawan@example.test'));
    await grantEventQuota('lorawan@example.test'); // two events under one account (isolation checks)
    await destroyAll(c);
    const mk = async (slug: string) => (await c.post('/api/events', { name: slug, slug, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 })).body.event;
    ev = await waitForState(c, (await mk(uniq('lora'))).id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    other = await waitForState(c, (await mk(uniq('lora-b'))).id, ['preflight', 'active']);
    await useInternalTier(other.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, {
      fields: [{ name: 'gps_2_latitude', type: 'number' }, { name: 'gps_2_longitude', type: 'number' }, { name: 'temperature_1', type: 'number', max: 60 }, { name: 'latitude_2', type: 'number' }, { name: 'longitude_2', type: 'number' }],
      mapping: { latitude: 'gps_2_latitude', longitude: 'gps_2_longitude' },
    });
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'buoy-1', devEui: '70-B3-D5-7E-D0-05-10-01' })).status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'buoy-2', devEui: EUI2 })).status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'dup', devEui: EUI2 })).status).toBe(409);
    expect((await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'bad', devEui: 'xyz' })).status).toBe(400);
    const csv = await c.post(`/api/events/${ev.id}/devices/csv`, 'device_id,dev_eui\nbuoy-3,70b3d57ed0051003\n');
    expect(csv.body.created).toHaveLength(1);
    const mkI = async (e: any, kind: string, decoder: string) => { const r = await c.post(`/api/events/${e.id}/integrations`, { kind, name: `${kind} ${decoder}`, decoder }); expect(r.status).toBe(201); return { id: r.body.integration.id, token: r.body.token }; };
    ttn = await mkI(ev, 'ttn', 'network');
    cs = await mkI(ev, 'chirpstack', 'network');
    lpp = await mkI(ev, 'ttn', 'cayenne-lpp');
  });
  afterAll(async () => { await destroyAll(c); });

  it('lists integrations with event-host webhook URLs and never the token', async () => {
    const list = (await c.get(`/api/events/${ev.id}/integrations`)).body.integrations;
    expect(list).toHaveLength(3);
    expect(list[0].webhookUrl).toBe(`http://${ev.slug}.conspectus.localhost:8080/api/v1/lorawan/ttn`);
    expect(JSON.stringify(list)).not.toContain(ttn.token);
    expect((await c.get(`/api/events/${ev.id}/devices`)).body.devices.find((d: any) => d.deviceId === 'buoy-1').devEui).toBe('70b3d57ed0051001');
  });

  it('The Things Stack uplink: committed before 200, decoded fields and radio metadata, retries are duplicates', async () => {
    const at = now();
    const body = ttnUplink({ devEui: EUI1, fCnt: 1, receivedAt: at });
    const r = await hook(ev.slug, 'ttn', ttn.token, body);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'accepted', deviceId: 'buoy-1' });
    const m = (await stored('buoy-1')).find((x: any) => x.messageId === r.body.messageId);
    expect(m.payload).toMatchObject({ temperature_1: 22.5, gps_2_latitude: 10.3, lora_rssi: -97, lora_gateways: 2, lora_f_cnt: 1 });
    expect((await hook(ev.slug, 'ttn', ttn.token, body)).body.status).toBe('duplicate'); // webhook retry
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.devices.find((d: any) => d.deviceId === 'buoy-1')?.position, 15_000, 200, 'position');
  });

  it('ChirpStack uplink, and non-uplink events are ignored', async () => {
    const r = await hook(ev.slug, 'chirpstack', cs.token, chirpstackUplink({ devEui: EUI2, fCnt: 5, time: now(), object: { temperature_1: 18 } }), '?event=up');
    expect(r).toMatchObject({ status: 200, body: { status: 'accepted', deviceId: 'buoy-2' } });
    expect((await hook(ev.slug, 'chirpstack', cs.token, { deviceInfo: { devEui: EUI2 } }, '?event=join')).status).toBe(202);
    expect((await hook(ev.slug, 'ttn', ttn.token, { end_device_ids: { dev_eui: EUI1 }, join_accept: {} })).body).toEqual({ status: 'ignored', reason: 'not an uplink (join_accept)' });
  });

  it('built-in Cayenne LPP decoder', async () => {
    const frm = encodeCayenneLpp([{ ch: 1, type: 'temperature', value: 21.3 }, { ch: 2, type: 'gps', lat: 10.31, lon: 123.97, alt: 2 }]).toString('base64');
    const r = await hook(ev.slug, 'ttn', lpp.token, ttnUplink({ devEui: '70b3d57ed0051003', fCnt: 3, receivedAt: now(), frm, decoded: { ignored: true } }));
    expect(r.body.status).toBe('accepted');
    const m = (await stored('buoy-3'))[0];
    expect(m.payload).toMatchObject({ temperature_1: 21.3, latitude_2: 10.31, longitude_2: 123.97, lora_payload_b64: frm });
    expect(m.payload.ignored).toBeUndefined(); // network-decoded payload not used with this decoder
  });

  it('unknown DevEUI and schema violations are rejected without retry storms; bad bodies are 400', async () => {
    const unknown = await hook(ev.slug, 'ttn', ttn.token, ttnUplink({ devEui: 'AAAAAAAAAAAAAAAA', fCnt: 1, receivedAt: now() }));
    expect(unknown).toMatchObject({ status: 202, body: { status: 'rejected' } });
    expect(unknown.body.reason).toMatch(/unknown DevEUI aaaaaaaaaaaaaaaa/);
    const hot = await hook(ev.slug, 'ttn', ttn.token, ttnUplink({ devEui: EUI1, fCnt: 2, receivedAt: now(), decoded: { temperature_1: 99 } }));
    expect(hot).toMatchObject({ status: 200, body: { status: 'rejected' } });
    expect(hot.body.errors[0]).toMatch(/temperature_1: 99 above maximum 60/);
    expect((await hook(ev.slug, 'ttn', ttn.token, { uplink_message: {} })).status).toBe(400);
    const rejected = (await c.get(`/api/events/${ev.id}/rejected`)).body.rejected;
    expect(rejected.some((x: any) => /unknown DevEUI/.test(x.errors[0]))).toBe(true);
    const integ = (await c.get(`/api/events/${ev.id}/integrations`)).body.integrations.find((i: any) => i.id === ttn.id);
    expect(integ).toMatchObject({ accepted: 2, ignored: 1 });
    expect(integ.rejected).toBeGreaterThanOrEqual(3);
    expect(integ.lastError).toBeTruthy();
  });

  it('authentication: missing, wrong, wrong-kind, other-event, revoked and rotated tokens', async () => {
    const b = ttnUplink({ devEui: EUI1, fCnt: 50, receivedAt: now() });
    expect((await hook(ev.slug, 'ttn', null, b)).status).toBe(401);
    expect((await hook(ev.slug, 'ttn', 'cxi_wrong', b)).status).toBe(401);
    expect((await hook(ev.slug, 'chirpstack', ttn.token, b)).status).toBe(401); // token is for the TTN integration
    const foreign = await c.post(`/api/events/${other.id}/integrations`, { kind: 'ttn', name: 'other' });
    expect((await hook(ev.slug, 'ttn', foreign.body.token, b)).status).toBe(401); // other event's token
    expect((await hook(other.slug, 'ttn', foreign.body.token, b)).body).toMatchObject({ status: 'rejected' }); // buoy-1 isn't in the other event
    expect((await hook(ev.slug, 'nope', ttn.token, b)).status).toBe(404);
    const rot = await c.post(`/api/events/${ev.id}/integrations/${cs.id}/rotate`);
    expect((await hook(ev.slug, 'chirpstack', cs.token, chirpstackUplink({ devEui: EUI2, fCnt: 6, time: now() }), '?event=up')).status).toBe(401);
    expect((await hook(ev.slug, 'chirpstack', rot.body.token, chirpstackUplink({ devEui: EUI2, fCnt: 6, time: now() }), '?event=up')).status).toBe(200);
    await c.post(`/api/events/${ev.id}/integrations/${lpp.id}/revoke`);
    expect((await hook(ev.slug, 'ttn', lpp.token, b)).status).toBe(401);
    const otherUser = client(await login('lorawan-other@example.test'));
    expect((await otherUser.get(`/api/events/${ev.id}/integrations`)).status).toBe(404);
  });

  it('event host webhook path through the same rewrite as other ingestion', async () => {
    const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const payload = JSON.stringify(ttnUplink({ devEui: EUI1, fCnt: 60, receivedAt: now() }));
      const u = new URL(API);
      const req = http.request({ hostname: u.hostname, port: u.port, path: '/api/v1/lorawan/ttn', method: 'POST', headers: { host: `${ev.slug}.conspectus.localhost:8080`, 'content-type': 'application/json', authorization: `Bearer ${ttn.token}`, 'content-length': Buffer.byteLength(payload) } }, (r) => {
        let d = ''; r.on('data', (x) => (d += x)); r.on('end', () => resolve({ status: r.statusCode ?? 0, body: JSON.parse(d) }));
      });
      req.on('error', reject); req.end(payload);
    });
    expect(res).toMatchObject({ status: 200, body: { status: 'accepted', deviceId: 'buoy-1' } });
  });

  it('simulator acts as The Things Stack and ChirpStack', async () => {
    const t = (await c.post(`/api/events/${ev.id}/integrations`, { kind: 'ttn', name: 'sim', decoder: 'cayenne-lpp' })).body.token;
    await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'sim-a', devEui: '1122334455667701' });
    const base = { apiUrl: API, slug: ev.slug, center: { lat: 10.31, lon: 123.97 }, steps: 10, stepSeconds: 1, duplicateRate: 0, outOfOrderRate: 0, batchSize: 5, seed: 3 };
    const s1 = await runSimulation({ ...base, protocol: 'ttn', devices: [{ deviceId: '1122334455667701', token: t }] });
    expect(s1.errors).toEqual([]);
    expect(s1.accepted).toBe(10);
    const k = (await c.post(`/api/events/${ev.id}/integrations`, { kind: 'chirpstack', name: 'sim cs', decoder: 'network' })).body.token;
    const s2 = await runSimulation({ ...base, protocol: 'chirpstack', seed: 4, devices: [{ deviceId: '1122334455667701', token: k }] });
    expect(s2.errors).toEqual([]);
    expect(s2.accepted).toBe(10);
    const msgs = await stored('sim-a');
    expect(msgs.some((m: any) => m.payload.latitude_2 !== undefined)).toBe(true); // LPP-decoded GPS
    expect(msgs.some((m: any) => m.payload.temperature !== undefined)).toBe(true); // network-decoded object
  });
});
