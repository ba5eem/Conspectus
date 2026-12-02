import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConspectusAuthError, ConspectusClient, enroll, ping } from '../../sdk/javascript/src/index.js';
import { API, client, destroyAll, login, uniq, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** JavaScript SDK (S22) against the running stack: HTTP, WebSocket and MQTT transports. */
describe('JavaScript SDK', () => {
  let c: Client;
  let ev: any;
  let base: string;
  const tokens: Record<string, string> = {};
  const dir = mkdtempSync(join(tmpdir(), 'cx-sdk-'));
  const stored = async (dev: string) => new Map((await c.get(`/api/events/${ev.id}/telemetry?device=${dev}&limit=500`)).body.messages.map((m: any) => [m.messageId, m]));

  beforeAll(async () => {
    c = client(await login('sdk-js@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'JS SDK', slug: uniq('sdkjs'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'temp', type: 'number', max: 60 }], mapping: {} });
    for (const d of ['js-http', 'js-ws', 'js-mqtt']) tokens[d] = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
    base = `${API}/api/v1/ingest/${ev.slug}`;
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('HTTP: ping, batches, preserved timestamps, duplicates, dead letters', async () => {
    expect((await ping(base, tokens['js-http'])).device_id).toBe('js-http');
    await expect(ping(base, 'cxd_nope')).rejects.toBeInstanceOf(ConspectusAuthError);
    const sdk = new ConspectusClient({ baseUrl: base, token: tokens['js-http'], deviceId: 'js-http' });
    const measured = new Date(Date.now() - 20_000);
    const ids = Array.from({ length: 150 }, (_, i) => sdk.record({ temp: i % 50 }, i === 0 ? { timestamp: measured } : {}));
    const r = await sdk.flush();
    expect(r).toMatchObject({ accepted: 150, remaining: 0, requests: 2 });
    const got = await stored('js-http');
    expect(ids.every((id) => got.has(id))).toBe(true);
    expect(new Date((got.get(ids[0]) as any).measuredAt).getTime()).toBe(measured.getTime());
    sdk.record({ temp: 1 }, { messageId: ids[1] });
    sdk.record({ temp: 99 });
    expect(await sdk.flush()).toMatchObject({ duplicates: 1, rejected: 1, remaining: 0 });
    expect((await sdk.deadLetters())[0].errors.join(' ')).toMatch(/above maximum/);
  });

  it('offline buffer persists in a file and drains after reconnecting, with exponential backoff', async () => {
    const file = join(dir, 'buffer.json');
    const delays: number[] = [];
    const off = new ConspectusClient({ baseUrl: 'http://api:3999/x', token: tokens['js-http'], deviceId: 'js-http', bufferFile: file, timeoutMs: 1500, sleepFn: async (ms) => { delays.push(ms); } });
    const ids = [1, 2, 3].map((t) => off.record({ temp: t }));
    expect((await off.flush({ maxAttempts: 4 })).remaining).toBe(3);
    expect(delays).toHaveLength(3);
    expect(delays[2]).toBeGreaterThan(delays[0]);
    const back = new ConspectusClient({ baseUrl: base, token: tokens['js-http'], deviceId: 'js-http', bufferFile: file });
    expect(await back.buffered()).toBe(3);
    expect((await back.flush()).accepted).toBe(3);
    const got = await stored('js-http');
    expect(ids.every((id) => got.has(id))).toBe(true);
  });

  it('WebSocket transport: first-frame auth, ack after commit', async () => {
    const sdk = new ConspectusClient({ baseUrl: base, token: tokens['js-ws'], deviceId: 'js-ws', transport: 'ws', transportOptions: { url: `${base.replace(/^http/, 'ws')}/ws` } });
    const ids = Array.from({ length: 5 }, () => sdk.record({ temp: 20 }));
    expect((await sdk.flush()).accepted).toBe(5);
    await sdk.close();
    const got = await stored('js-ws');
    expect(ids.every((id) => got.has(id))).toBe(true);
  });

  it('MQTT transport: QoS 1 and results from the ack topic', async () => {
    const sdk = new ConspectusClient({ baseUrl: base, token: tokens['js-mqtt'], deviceId: 'js-mqtt', transport: 'mqtt', transportOptions: { url: process.env.MQTT_URL ?? 'mqtt://api:1883', eventSlug: ev.slug } });
    const ids = Array.from({ length: 4 }, () => sdk.record({ temp: 21 }));
    expect((await sdk.flush()).accepted).toBe(4);
    await sdk.close();
    const got = await stored('js-mqtt');
    expect(ids.every((id) => got.has(id))).toBe(true);
  });

  it('enrollment returns a working device token', async () => {
    const t = await c.post(`/api/events/${ev.id}/enrollment-tokens`, { name: 'js', maxDevices: 1 });
    const dev = await enroll(base, t.body.secret, 'js-enrolled', { name: 'From the JS SDK' });
    expect((await ping(base, dev.token)).device_id).toBe('js-enrolled');
  });
});
