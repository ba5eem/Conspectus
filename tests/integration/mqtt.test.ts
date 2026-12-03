import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { connectAsync, type MqttClient } from 'mqtt';
import { runSimulation } from '../../services/simulator/src/sim.ts';
import { client, destroyAll, login, uniq, waitFor, waitForState, type Client, grantEventQuota, useInternalTier } from '../helpers.ts';

/** MQTT ingestion (ADR 0008): auth, topic ACL, commit-before-PUBACK, results, revocation, isolation, TLS. */
const MQTT = process.env.MQTT_URL ?? 'mqtt://api:1883';
const MQTTS = process.env.MQTTS_URL ?? 'mqtts://api:8883';
const CA = process.env.MQTT_CA_FILE ?? '/run/certs/mqtt.crt';
const topic = (slug: string, dev: string, kind: 'telemetry' | 'ack') => `conspectus/v1/${slug}/devices/${dev}/${kind}`;
const open: MqttClient[] = [];

async function connect(slug: string, token: string, extra: Record<string, unknown> = {}, url = MQTT): Promise<MqttClient> {
  const c = await connectAsync(url, { username: slug, password: token, clientId: uniq('t'), reconnectPeriod: 0, connectTimeout: 5000, ...extra });
  open.push(c);
  return c;
}

/** Subscribes to the device's ack topic and returns a reader for the n-th ack. */
async function acks(c: MqttClient, slug: string, dev: string) {
  const msgs: any[] = [];
  c.on('message', (t, p) => { if (t === topic(slug, dev, 'ack')) msgs.push(JSON.parse(p.toString())); });
  const granted = await c.subscribeAsync(topic(slug, dev, 'ack'), { qos: 1 });
  expect(granted[0].qos).toBe(1);
  return (n: number) => waitFor(async () => (msgs.length >= n ? msgs[n - 1] : null), 10_000, 50, `ack #${n}`);
}

/** A denied subscription gets a failure SUBACK (0x80), which mqtt.js surfaces as a rejection. */
async function denied(c: MqttClient, t: string): Promise<boolean> {
  try {
    await c.subscribeAsync(t);
    return false;
  } catch (e: any) {
    return e?.packet?.granted?.[0] === 128;
  }
}

const closed = (c: MqttClient, ms = 15_000) => new Promise<boolean>((resolve) => {
  if (!c.connected) return resolve(true);
  const t = setTimeout(() => resolve(false), ms);
  c.once('close', () => { clearTimeout(t); resolve(true); });
});

describe('MQTT ingestion', () => {
  let c: Client;
  let a: any;
  let b: any;
  const tok: Record<string, string> = {};
  const msg = (id: string, extra: object = {}) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97, temp: 25, ...extra });
  const stored = async (ev: any, dev: string) => (await c.get(`/api/events/${ev.id}/telemetry?device=${dev}&limit=500`)).body.messages.map((m: any) => m.messageId);

  beforeAll(async () => {
    c = client(await login('mqtt@example.test'));
    await grantEventQuota('mqtt@example.test'); // two events under one account (isolation checks)
    await destroyAll(c);
    const mk = async (slug: string) => (await c.post('/api/events', { name: slug, slug, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 })).body.event;
    a = await mk(uniq('mq-a'));
    b = await mk(uniq('mq-b'));
    a = await waitForState(c, a.id, ['preflight', 'active']);
    await useInternalTier(a.id); // dense test data (ADR 0034)
    b = await waitForState(c, b.id, ['preflight', 'active']);
    await useInternalTier(b.id); // dense test data (ADR 0034)
    for (const ev of [a, b]) {
      await c.put(`/api/events/${ev.id}/schema`, {
        fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number', max: 100 }],
        mapping: { latitude: 'lat', longitude: 'lon' },
      });
    }
    const csv = await c.post(`/api/events/${a.id}/devices/csv`, 'device_id\nd1\nd2\nd3\nd4\n');
    for (const d of csv.body.created) tok[d.deviceId] = d.token;
    tok.b1 = (await c.post(`/api/events/${b.id}/devices`, { deviceId: 'b1' })).body.device.token;
  });
  afterAll(async () => {
    await Promise.all(open.map((x) => x.endAsync(true).catch(() => {})));
    await destroyAll(c);
  });

  it('rejects bad credentials, unknown events and tokens from another event', async () => {
    await expect(connect(a.slug, 'cxd_wrong')).rejects.toThrow(/Bad username or password/);
    await expect(connect('no-such-event', tok.d1)).rejects.toThrow(/Bad username or password/);
    await expect(connect(b.slug, tok.d1)).rejects.toThrow(/Bad username or password/);
    await expect(connect(a.slug, '')).rejects.toThrow(/Bad username or password/);
  });

  it('enforces topic ACLs: own ack topic only; publishing elsewhere disconnects and stores nothing', async () => {
    const d1 = await connect(a.slug, tok.d1);
    expect(await denied(d1, topic(a.slug, 'd2', 'ack'))).toBe(true);
    expect(await denied(d1, `conspectus/v1/${a.slug}/#`)).toBe(true);
    expect(await denied(d1, topic(b.slug, 'b1', 'ack'))).toBe(true);
    expect((await d1.subscribeAsync(topic(a.slug, 'd1', 'ack'), { qos: 1 }))[0].qos).toBe(1);
    d1.publish(topic(a.slug, 'd2', 'telemetry'), JSON.stringify(msg('spoof-1')), { qos: 0 });
    expect(await closed(d1, 5000)).toBe(true);

    const r = await connect(a.slug, tok.d1);
    r.publish(topic(a.slug, 'd1', 'telemetry'), JSON.stringify(msg('retained-1')), { qos: 0, retain: true });
    expect(await closed(r, 5000)).toBe(true);
    expect(await stored(a, 'd2')).toEqual([]);
    expect(await stored(a, 'd1')).not.toContain('retained-1');
  });

  it('QoS 1: PUBACK arrives only after the message is durably stored; results on the ack topic', async () => {
    const d1 = await connect(a.slug, tok.d1);
    const ack = await acks(d1, a.slug, 'd1');
    await d1.publishAsync(topic(a.slug, 'd1', 'telemetry'), JSON.stringify(msg('q1-1')), { qos: 1 });
    // No waiting: the PUBACK itself implies the commit already happened.
    expect(await stored(a, 'd1')).toContain('q1-1');
    expect(await ack(1)).toMatchObject({ accepted: 1, duplicates: 0, rejected: 0, results: [{ message_id: 'q1-1', status: 'accepted' }] });

    await d1.publishAsync(topic(a.slug, 'd1', 'telemetry'), JSON.stringify(msg('q1-1')), { qos: 1 });
    expect(await ack(2)).toMatchObject({ accepted: 0, duplicates: 1 });

    await d1.publishAsync(topic(a.slug, 'd1', 'telemetry'), JSON.stringify({ messages: [msg('q1-2'), msg('q1-3', { temp: 150 }), msg('q1-4', { device_id: 'd2' })] }), { qos: 1 });
    const third = await ack(3);
    expect(third.results.map((x: any) => x.status)).toEqual(['accepted', 'rejected', 'rejected']);
    expect(third.results[1].errors[0]).toMatch(/temp: 150 above maximum 100/);

    await d1.publishAsync(topic(a.slug, 'd1', 'telemetry'), 'not json{', { qos: 1 });
    expect((await ack(4)).results[0].errors[0]).toMatch(/not valid JSON/);
    const rejected = (await c.get(`/api/events/${a.id}/rejected`)).body.rejected;
    expect(rejected.some((r: any) => r.errors[0].includes('not valid JSON'))).toBe(true);

    // QoS 0 is best effort for the transport, but the message still goes through the same pipeline.
    d1.publish(topic(a.slug, 'd1', 'telemetry'), JSON.stringify(msg('q0-1')), { qos: 0 });
    await waitFor(async () => (await stored(a, 'd1')).includes('q0-1'), 10_000, 100, 'QoS 0 message stored');
  });

  it('shares the pipeline with REST: same storage, same exports, processed by the event worker', async () => {
    const state = await waitFor(async () => {
      const s = (await c.get(`/api/events/${a.id}/state`)).body;
      return s.counts.pending === 0 && s.devices.find((d: any) => d.deviceId === 'd1')?.position ? s : null;
    }, 15_000, 200, 'worker processing');
    expect(state.devices.find((d: any) => d.deviceId === 'd1').position).toMatchObject({ lat: 10.31, lon: 123.97, source: 'telemetry' });
    const jsonl = await (await c.raw(`/api/events/${a.id}/export.jsonl`)).text();
    expect(jsonl).toContain('"message_id":"q1-1"');
  });

  it('isolation: an event B device only reaches event B', async () => {
    const b1 = await connect(b.slug, tok.b1);
    const ack = await acks(b1, b.slug, 'b1');
    await b1.publishAsync(topic(b.slug, 'b1', 'telemetry'), JSON.stringify(msg('q1-1')), { qos: 1 });
    expect((await ack(1)).accepted).toBe(1); // same message_id as in event A: independent record
    expect(await denied(b1, topic(a.slug, 'd1', 'ack'))).toBe(true);
    b1.publish(topic(a.slug, 'd1', 'telemetry'), JSON.stringify(msg('cross-1')), { qos: 0 });
    expect(await closed(b1, 5000)).toBe(true);
    expect(await stored(a, 'd1')).not.toContain('cross-1');
  });

  it('revoking or rotating a device disconnects its live session', async () => {
    const d3 = await connect(a.slug, tok.d3);
    expect((await c.post(`/api/events/${a.id}/devices/d3/revoke`)).status).toBe(200);
    expect(await closed(d3)).toBe(true);
    await expect(connect(a.slug, tok.d3)).rejects.toThrow(/Bad username or password/);

    const d2 = await connect(a.slug, tok.d2);
    const rotated = await c.post(`/api/events/${a.id}/devices/d2/rotate`);
    expect(await closed(d2)).toBe(true);
    await expect(connect(a.slug, tok.d2)).rejects.toThrow(/Bad username or password/);
    tok.d2 = rotated.body.device.token;
    const again = await connect(a.slug, tok.d2);
    expect(again.connected).toBe(true);
    await again.endAsync();
  });

  it.skipIf(!existsSync(CA))('MQTT over TLS (mqtts://, port 8883)', async () => {
    const s = await connect(a.slug, tok.d4, { ca: readFileSync(CA), servername: 'api' }, MQTTS);
    const ack = await acks(s, a.slug, 'd4');
    await s.publishAsync(topic(a.slug, 'd4', 'telemetry'), JSON.stringify(msg('tls-1')), { qos: 1 });
    expect((await ack(1)).accepted).toBe(1);
    // An untrusted certificate is refused by the client.
    await expect(connect(a.slug, tok.d4, { rejectUnauthorized: true }, MQTTS)).rejects.toThrow();
  });

  it('drives telemetry through MQTT with the simulator', async () => {
    const stats = await runSimulation({
      apiUrl: '', protocol: 'mqtt', mqttUrl: MQTT, slug: a.slug, center: { lat: 10.31, lon: 123.97 }, steps: 20, stepSeconds: 1,
      devices: [{ deviceId: 'd1', token: tok.d1 }, { deviceId: 'd2', token: tok.d2 }], duplicateRate: 0.1, batchSize: 5, seed: 11,
      fields: { latitude: 'lat', longitude: 'lon' },
    });
    expect(stats.errors).toEqual([]);
    expect(stats.accepted).toBe(40);
    expect(stats.rejected).toBe(0);
  });

  it('destroying the event disconnects devices and refuses new sessions', async () => {
    const d1 = await connect(a.slug, tok.d1);
    await c.post(`/api/events/${a.id}/destroy`, { confirmSlug: a.slug });
    expect(await closed(d1, 30_000)).toBe(true);
    await waitForState(c, a.id, ['destroyed'], 60_000);
    await expect(connect(a.slug, tok.d1)).rejects.toThrow(/Bad username or password/);
  });
});
