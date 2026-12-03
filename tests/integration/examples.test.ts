import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { client, destroyAll, docker, login, uniq, waitForState, type Client, useInternalTier } from '../helpers.ts';

/**
 * Runs the published shell examples (S22) in throwaway curl and mosquitto containers on the control
 * network, against a real event: the cURL script through Traefik's event host, the MQTT script
 * against the broker. The examples must work exactly as documented.
 */
const CURL_IMAGE = 'curlimages/curl:8.11.1';
const MOSQ_IMAGE = 'eclipse-mosquitto:2.0.20';
const NET = 'conspectus_control';

async function pull(image: string) {
  try { await docker.getImage(image).inspect(); return; } catch { /* pull */ }
  await new Promise<void>((resolve, reject) => docker.pull(image, (err: any, stream: any) => err ? reject(err) : docker.modem.followProgress(stream, (e: any) => e ? reject(e) : resolve())));
}
async function run(image: string, script: string, env: Record<string, string>, networkMode = NET): Promise<{ code: number; out: string }> {
  const out = new PassThrough();
  let text = '';
  out.on('data', (d) => { text += d.toString(); });
  const [res, container] = await docker.run(image, ['sh', '-c', script], out, {
    Entrypoint: [], Env: Object.entries(env).map(([k, v]) => `${k}=${v}`),
    Labels: { 'io.conspectus.managed': 'true' },
    HostConfig: { NetworkMode: networkMode, AutoRemove: false },
  });
  await container.remove({ force: true }).catch(() => {});
  return { code: res.StatusCode, out: text };
}

describe('published shell examples', () => {
  let c: Client;
  let ev: any;
  beforeAll(async () => {
    await Promise.all([pull(CURL_IMAGE), pull(MOSQ_IMAGE)]);
    c = client(await login('examples@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Examples', slug: uniq('exm'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
  }, 300_000);
  afterAll(async () => { await destroyAll(c); });

  it('examples/curl/send.sh: ping and send through the event host', async () => {
    const token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'curl-1' })).body.device.token;
    // *.localhost always resolves to 127.0.0.1 (RFC 6761), so run inside Traefik's network namespace,
    // where 127.0.0.1:8080 is Traefik: the request takes the real event-host route.
    const r = await run(CURL_IMAGE, readFileSync('examples/curl/send.sh', 'utf8'), { EVENT_HOST: `http://${ev.slug}.conspectus.localhost:8080`, DEVICE_TOKEN: token, DEVICE_ID: 'curl-1' }, 'container:conspectus-traefik-1');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('"device_id":"curl-1"');
    expect(r.out).toContain('"accepted":1');
  }, 60_000);

  it('examples/mqtt/mosquitto.sh: QoS 1 publish and the result on the ack topic', async () => {
    const token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'mosq-1' })).body.device.token;
    const r = await run(MOSQ_IMAGE, readFileSync('examples/mqtt/mosquitto.sh', 'utf8'), { EVENT: ev.slug, HOST: 'api', DEVICE_ID: 'mosq-1', DEVICE_TOKEN: token, PLAIN: '1' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('"status":"accepted"');
  }, 60_000);

  it('sample payloads are accepted by a matching schema', async () => {
    await c.put(`/api/events/${ev.id}/schema`, { fields: [
      { name: 'latitude', type: 'number' }, { name: 'longitude', type: 'number' }, { name: 'altitude', type: 'number' }, { name: 'battery', type: 'number' },
      { name: 'speed', type: 'number' }, { name: 'temperature', type: 'number', max: 60 }, { name: 'flight_mode', type: 'string' }, { name: 'armed', type: 'boolean' },
      { name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }], mapping: { latitude: 'latitude', longitude: 'longitude' }, additionalFields: 'reject' });
    const tok = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'drone-001' })).body.device.token;
    const fresh = (m: any) => ({ ...m, timestamp: new Date().toISOString() });
    const single = JSON.parse(readFileSync('examples/payloads/single.json', 'utf8'));
    const batch = JSON.parse(readFileSync('examples/payloads/batch.json', 'utf8'));
    const { ingest } = await import('../helpers.ts');
    expect((await ingest(ev.slug, tok, fresh(single))).body.accepted).toBe(1);
    expect((await ingest(ev.slug, tok, { messages: batch.messages.map(fresh) })).body.accepted).toBe(3);
  });
});
