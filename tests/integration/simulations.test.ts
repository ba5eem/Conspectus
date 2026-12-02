import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, client, destroyAll, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';
import { runSimulation } from '../../services/simulator/src/sim.ts';

/** Researcher-run simulator (S23, ADR 0029): genuine pipeline, flagged devices, controls, quotas. */
describe('researcher simulator', () => {
  let c: Client;
  let ev: any;
  const count = async (dev?: string) => (await c.get(`/api/events/${ev.id}/telemetry?limit=500${dev ? `&device=${dev}` : ''}`)).body.messages.length;
  const sim = async (sid: string) => (await c.get(`/api/events/${ev.id}/simulations`)).body.simulations.find((s: any) => s.id === sid);

  beforeAll(async () => {
    c = client(await login('simulator@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Sim', slug: uniq('sim'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { lat: 10.31, lon: 123.97, zoom: 14 } });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('needs a schema and a geofence for violations; respects the device limit; observers cannot start', async () => {
    expect((await c.post(`/api/events/${ev.id}/simulations`, { scenario: 'waypoints', deviceCount: 2 })).body.error).toBe('no_schema');
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'battery', type: 'number' }, { name: 'temp', type: 'number', min: -10, max: 40 }], mapping: { latitude: 'lat', longitude: 'lon', battery: 'battery' } });
    expect((await c.post(`/api/events/${ev.id}/simulations`, { scenario: 'waypoints', deviceCount: 2, geofenceViolations: true })).body.error).toBe('no_geofence');
    expect((await c.post(`/api/events/${ev.id}/simulations`, { scenario: 'waypoints', deviceCount: 101 })).status).toBe(400);
    await c.post(`/api/events/${ev.id}/members`, { email: 'simulator-observer@example.test', role: 'observer' });
    const obs = client(await login('simulator-observer@example.test'));
    expect((await obs.post(`/api/events/${ev.id}/simulations`, { scenario: 'waypoints', deviceCount: 1 })).status).toBe(403);
    expect((await obs.get(`/api/events/${ev.id}/simulations`)).status).toBe(200);
  });

  it('runs through the ingestion pipeline with flagged devices, duplicates and invalid payloads', async () => {
    await c.post(`/api/events/${ev.id}/geofences`, { name: 'Zone', coordinates: [[123.968, 10.308], [123.972, 10.308], [123.972, 10.312], [123.968, 10.312], [123.968, 10.308]] });
    const r = await c.post(`/api/events/${ev.id}/simulations`, { name: 'Drone sweep', scenario: 'formation', deviceCount: 3, intervalSeconds: 1, seed: 1234, duplicateRate: 0.3, invalidRate: 0.2, geofenceViolations: true });
    expect(r.status).toBe(201);
    expect(r.body.simulation).toMatchObject({ status: 'running', scenario: 'formation', deviceCount: 3, seed: 1234 });
    const s = await waitFor(async () => { const x = await sim(r.body.simulation.id); return x.stats.accepted >= 9 && x.stats.duplicates > 0 && x.stats.rejected > 0 ? x : null; }, 30_000, 1000, 'simulated traffic');
    expect(s.stats.sent).toBeGreaterThanOrEqual(s.stats.accepted + s.stats.duplicates + s.stats.rejected - 1);
    const devices = (await c.get(`/api/events/${ev.id}/devices`)).body.devices.filter((d: any) => d.simulated);
    expect(devices).toHaveLength(3);
    expect(devices[0].tokenPrefix).toBe('simulated');
    const state = (await c.get(`/api/events/${ev.id}/state`)).body.devices.filter((d: any) => d.simulated);
    expect(state.length).toBe(3);
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.devices.some((d: any) => d.simulated && d.position), 20_000, 500, 'positions');
    const rejected = (await c.get(`/api/events/${ev.id}/rejected`)).body.rejected;
    expect(rejected.length).toBeGreaterThan(0);
  }, 60_000);

  it('pause stops sending, resume continues, stop delivers buffered data, devices can be removed', async () => {
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'battery', type: 'number' }, { name: 'temp', type: 'number', min: -10, max: 40 }], mapping: { latitude: 'lat', longitude: 'lon', battery: 'battery' } });
    const r = await c.post(`/api/events/${ev.id}/simulations`, { name: 'Sensors', scenario: 'stationary', deviceCount: 2, intervalSeconds: 1, seed: 99, dropoutRate: 0.5, devicePrefix: 'stn' });
    const sid = r.body.simulation.id;
    await waitFor(async () => (await sim(sid)).stats.accepted >= 4, 30_000, 1000, 'first data');
    expect((await c.post(`/api/events/${ev.id}/simulations/${sid}/pause`)).body.simulation.status).toBe('paused');
    const devKeys = (await c.get(`/api/events/${ev.id}/devices`)).body.devices.filter((d: any) => d.deviceId.startsWith('stn-')).map((d: any) => d.deviceId);
    const paused = await Promise.all(devKeys.map((d: string) => count(d)));
    // Pausing flushed every device's buffer: both devices have the same number of steps.
    expect(paused[0]).toBe(paused[1]);
    await new Promise((res) => setTimeout(res, 2500));
    expect(await Promise.all(devKeys.map((d: string) => count(d)))).toEqual(paused);
    expect((await c.post(`/api/events/${ev.id}/simulations/${sid}/resume`)).body.simulation.status).toBe('running');
    await waitFor(async () => (await count(devKeys[0])) + (await count(devKeys[1])) > paused[0] + paused[1], 20_000, 1000, 'more data after resume');
    expect((await c.post(`/api/events/${ev.id}/simulations/${sid}/remove-devices`)).status).toBe(409); // stop first
    const stopped = await c.post(`/api/events/${ev.id}/simulations/${sid}/stop`);
    expect(stopped.body.simulation.status).toBe('stopped');
    expect(stopped.body.simulation.stats.buffered).toBe(0);
    const after = await Promise.all(devKeys.map((d: string) => count(d)));
    expect(after[0]).toBe(after[1]); // offline buffers delivered on stop
    // Some messages arrived late (sent after an offline period): received well after measured.
    const msgs = (await c.get(`/api/events/${ev.id}/telemetry?limit=500&device=${devKeys[0]}`)).body.messages;
    expect(msgs.some((m: any) => new Date(m.receivedAt).getTime() - new Date(m.measuredAt).getTime() > 2500)).toBe(true);
    expect((await c.post(`/api/events/${ev.id}/simulations/${sid}/remove-devices`)).body.revoked).toBe(2);
    expect((await c.post(`/api/events/${ev.id}/simulations/${sid}/resume`)).status).toBe(409);
  }, 120_000);

  it('the standalone CLI simulator uses the same scenarios (vehicle) through the API', async () => {
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'latitude', type: 'number' }, { name: 'longitude', type: 'number' }, { name: 'battery', type: 'number' }, { name: 'speed', type: 'number' }, { name: 'temperature', type: 'number', min: -10, max: 45 }], mapping: { latitude: 'latitude', longitude: 'longitude', battery: 'battery', speed: 'speed' } });
    const d = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'cli-car-1' });
    const stats = await runSimulation({ apiUrl: API, slug: ev.slug, devices: [{ deviceId: 'cli-car-1', token: d.body.device.token }], center: { lat: 10.31, lon: 123.97 },
      steps: 12, stepSeconds: 5, startTime: new Date(Date.now() - 70_000), seed: 5, duplicateRate: 0, outOfOrderRate: 0, scenario: { kind: 'vehicle' } });
    expect(stats.accepted).toBe(12);
    expect(stats.rejected).toBe(0);
  });
});
