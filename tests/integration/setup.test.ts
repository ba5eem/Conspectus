import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCHEMA_PRESETS } from '#shared/templates.ts';
import { client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** S23 setup screens' APIs: capacity check, wizard schema, inspector, device series, schema history, templates. */
describe('setup and inspection APIs', () => {
  let c: Client;
  let ev: any;
  let token: string;
  beforeAll(async () => {
    c = client(await login('setup-apis@example.test'));
    await destroyAll(c);
  });
  afterAll(async () => { await destroyAll(c); });

  it('capacity check mirrors admission rules without reserving anything', async () => {
    const day = 86_400_000;
    const t = Date.now() + 50 * day;
    const q = (s: number, e: number) => c.get(`/api/events/capacity-check?startsAt=${new Date(s).toISOString()}&endsAt=${new Date(e).toISOString()}&preflightDays=1`);
    const ok = await q(t, t + day);
    expect(ok.body).toMatchObject({ available: true, problems: [], account: { overlapping: 0, limit: 1 } });
    expect((await q(t, t + 4 * day)).body.problems.join(' ')).toMatch(/at most 72 hours/);
    expect((await c.get('/api/events')).body.events.filter((e: any) => e.state !== 'destroyed')).toHaveLength(0);
  });

  it('a wizard-chosen schema preset is applied when the environment is ready', async () => {
    const preset = SCHEMA_PRESETS.find((p) => p.id === 'builtin-weather-station')!;
    const r = await c.post('/api/events', { name: 'Setup', slug: uniq('setup'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, schema: preset.schema, expectedIntervalSeconds: 10 });
    expect(r.status).toBe(201);
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    const schema = await waitFor(async () => (await c.get(`/api/events/${ev.id}/schema`)).body.schema, 30_000, 500, 'schema applied');
    expect(schema.definition.fields.map((f: any) => f.name)).toContain('wind_speed');
    token = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'ws-1' })).body.device.token;
  }, 200_000);

  it('inspector interleaves accepted and rejected messages with per-device status and interval', async () => {
    const now = Date.now();
    await ingest(ev.slug, token, [0, 1, 2, 3].map((i) => ({ message_id: `m${i}`, timestamp: new Date(now - (4 - i) * 10_000).toISOString(), temperature: 20 + i, wind_speed: 3 })));
    await ingest(ev.slug, token, { message_id: 'bad', timestamp: new Date().toISOString(), temperature: 'warm' });
    // Status comes from processed state: wait for the worker (asynchronous, normally sub-second).
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 20_000, 200, 'processing');
    const d = (await c.get(`/api/events/${ev.id}/inspector`)).body;
    expect(d.recent.some((m: any) => m.kind === 'rejected' && m.errors.join(' ').includes('temperature'))).toBe(true);
    expect(d.recent.filter((m: any) => m.kind === 'accepted')).toHaveLength(4);
    const dev = d.devices.find((x: any) => x.deviceId === 'ws-1');
    expect(dev).toMatchObject({ online: true, messagesLast10Min: 4, meanIntervalSeconds: 10, expectedIntervalSeconds: 10, lastProtocol: 'rest' });
  });

  it('device series returns numeric history and alerts for the device panel; schema history counts messages', async () => {
    const s = (await c.get(`/api/events/${ev.id}/devices/ws-1/series?minutes=15`)).body;
    expect(s.series.temperature.map((p: any) => p[1])).toEqual([20, 21, 22, 23]);
    expect((await c.get(`/api/events/${ev.id}/devices/nope/series`)).status).toBe(404);
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'temperature', type: 'number' }], mapping: {} });
    const v = (await c.get(`/api/events/${ev.id}/schema/versions`)).body.versions;
    expect(v).toHaveLength(2);
    expect(v[1]).toMatchObject({ version: 1, fields: 8, messages: 4 });
    expect(v[0]).toMatchObject({ version: 2, messages: 0 });
  });

  it('built-in templates include GPS tracking and weather stations', async () => {
    const t = (await c.get('/api/templates')).body.templates.filter((x: any) => x.builtIn).map((x: any) => x.name);
    expect(t).toEqual(expect.arrayContaining(['GPS tracking', 'Weather stations']));
    expect(t.length).toBeGreaterThanOrEqual(6);
  });
});
