import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { circleRing } from '#shared/geo.ts';
import { API, client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client } from '../helpers.ts';

/** Map features, geofence editing and imports (S24, ADR 0030), including invalid and abusive imports. */
describe('map features and imports', () => {
  let c: Client;
  let ev: any;
  beforeAll(async () => {
    c = client(await login('mapfeatures@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Map', slug: uniq('map'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('provider configuration is public and marks unconfigured providers unavailable', async () => {
    const p = await (await fetch(`${API}/api/platform`)).json() as any;
    expect(p.map.styles[0]).toMatchObject({ id: 'streets' });
    expect(p.map.satellite.available).toBe(false);
    expect(p.map.satellite.reason).toMatch(/MAP_SATELLITE_TILES/);
    expect(typeof p.map.terrain.available).toBe('boolean');
  });

  it('markers, waypoint routes and overlay imports are stored and listed', async () => {
    const m = await c.post(`/api/events/${ev.id}/map-features`, { kind: 'marker', name: 'Base camp', geometry: { type: 'Point', coordinates: [123.97, 10.31] }, style: { color: '#e34948', icon: 'star' } });
    expect(m.status).toBe(201);
    const w = await c.post(`/api/events/${ev.id}/map-features`, { kind: 'waypoints', name: 'Patrol', geometry: { type: 'LineString', coordinates: [[123.96, 10.30], [123.97, 10.31], [123.98, 10.30]] } });
    expect(w.status).toBe(201);
    const imp = await c.post(`/api/events/${ev.id}/map-features`, { features: [
      { kind: 'overlay', name: 'Trail', geometry: { type: 'LineString', coordinates: [[1, 1, 100], [2, 2, 110]] }, source: 'trails.kml' },
      { kind: 'overlay', name: 'Area', geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] } },
    ] });
    expect(imp.body.features).toHaveLength(2);
    expect(imp.body.features[0].geometry.coordinates[0]).toEqual([1, 1]); // altitude dropped: 2D storage
    const list = (await c.get(`/api/events/${ev.id}/map-features`)).body.features;
    expect(list.map((f: any) => f.kind)).toEqual(['marker', 'waypoints', 'overlay', 'overlay']);
    expect((await c.del(`/api/events/${ev.id}/map-features/${m.body.features[0].id}`)).status).toBe(200);
  });

  it('refuses invalid and abusive imports before storing anything', async () => {
    const before = (await c.get(`/api/events/${ev.id}/map-features`)).body.features.length;
    const bowtie = { type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] };
    const r1 = await c.post(`/api/events/${ev.id}/map-features`, { features: [{ kind: 'overlay', name: 'ok', geometry: { type: 'Point', coordinates: [0, 0] } }, { kind: 'overlay', name: 'Bowtie', geometry: bowtie }] });
    expect(r1).toMatchObject({ status: 400, body: { error: 'invalid_geometry' } });
    expect((await c.post(`/api/events/${ev.id}/map-features`, { kind: 'overlay', name: 'x', geometry: { type: 'Point', coordinates: [200, 0] } })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/map-features`, { kind: 'marker', name: 'x', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } })).status).toBe(400);
    const huge = Array.from({ length: 5001 }, (_, i) => [i / 10000, 0]);
    expect((await c.post(`/api/events/${ev.id}/map-features`, { kind: 'overlay', name: 'huge', geometry: { type: 'LineString', coordinates: huge } })).status).toBe(400);
    const tooMany = Array.from({ length: 201 }, (_, i) => ({ kind: 'overlay', name: `p${i}`, geometry: { type: 'Point', coordinates: [0, 0] } }));
    expect((await c.post(`/api/events/${ev.id}/map-features`, { features: tooMany })).status).toBe(400);
    const big = await fetch(`${API}/api/events/${ev.id}/map-features`, { method: 'POST', headers: { cookie: (c as any).cookie ?? '', 'content-type': 'application/json' }, body: '{"x":"' + 'a'.repeat(3 * 1024 * 1024) + '"}' });
    expect([401, 413]).toContain(big.status);
    expect((await c.get(`/api/events/${ev.id}/map-features`)).body.features.length).toBe(before);
  });

  it('imports polygons as geofences (all or nothing), renames and disables them; disabled geofences raise no alerts', async () => {
    const lineAsFence = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [{ name: 'Line', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] });
    expect(lineAsFence.body.error).toBe('invalid_geometry');
    const imp = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [
      { name: 'Circle zone', geometry: { type: 'Polygon', coordinates: [circleRing([123.97, 10.31], 300)] } },
      { name: 'Islands', geometry: { type: 'MultiPolygon', coordinates: [[[[124, 10], [124.01, 10], [124.01, 10.01], [124, 10.01], [124, 10]]], [[[124.1, 10], [124.11, 10], [124.11, 10.01], [124.1, 10]]]] } },
    ] });
    expect(imp.status).toBe(201);
    expect(imp.body.geofences.map((g: any) => g.name)).toEqual(['Circle zone', 'Islands 1', 'Islands 2']);
    const zone = imp.body.geofences[0];
    expect((await c.patch(`/api/events/${ev.id}/geofences/${zone.id}`, { name: 'Landing circle', active: false })).body.geofence).toMatchObject({ name: 'Landing circle', active: false });
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'alt', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon', altitude: 'alt' } });
    const tok = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'drone-1' })).body.device.token;
    await ingest(ev.slug, tok, { message_id: 'in-zone', timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97, alt: 42 });
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 20_000, 200, 'processing');
    const alerts = (await c.get(`/api/events/${ev.id}/alerts?status=`)).body.alerts;
    expect(alerts.some((a: any) => a.geofenceId === zone.id)).toBe(false);
    const st = (await c.get(`/api/events/${ev.id}/state`)).body.devices.find((d: any) => d.deviceId === 'drone-1');
    expect(st.altitude).toBe(42); // altitude for map labels and 3D columns
  });

  it('keeps interior rings: a point in a hole is outside, a point between the rings is inside (#74)', async () => {
    const outer = [[125, 11], [125.02, 11], [125.02, 11.02], [125, 11.02], [125, 11]];
    const hole = [[125.005, 11.005], [125.015, 11.005], [125.015, 11.015], [125.005, 11.015], [125.005, 11.005]];
    const imp = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [{ name: 'Ring with exclusion', geometry: { type: 'Polygon', coordinates: [outer, hole] } }] });
    expect(imp.status).toBe(201);
    const fence = imp.body.geofences[0];
    expect(fence.geometry.coordinates).toHaveLength(2); // the hole survives the import
    // a hole outside the shell is invalid and refused, not silently dropped
    const bad = await c.post(`/api/events/${ev.id}/geofences/import`, { geofences: [{ name: 'Bad hole', geometry: { type: 'Polygon', coordinates: [outer, [[126, 12], [126.01, 12], [126.01, 12.01], [126, 12]]] } }] });
    expect(bad.body.error).toBe('invalid_geometry');
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'alt', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon', altitude: 'alt' } });
    const inHole = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'in-hole' })).body.device.token;
    const between = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'between-rings' })).body.device.token;
    await ingest(ev.slug, inHole, { message_id: 'h1', timestamp: new Date().toISOString(), lat: 11.01, lon: 125.01 });
    await ingest(ev.slug, between, { message_id: 'b1', timestamp: new Date().toISOString(), lat: 11.002, lon: 125.002 });
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 20_000, 200, 'processing');
    const alerts = await waitFor(async () => {
      const list = (await c.get(`/api/events/${ev.id}/alerts?status=`)).body.alerts.filter((a: any) => a.geofenceId === fence.id);
      return list.some((a: any) => a.deviceId === 'between-rings') ? list : null;
    }, 20_000, 300, 'enter alert for the device between the rings');
    expect(alerts.some((a: any) => a.deviceId === 'in-hole')).toBe(false);
  });

  it('device icon, colour, manual location and interval can be edited; observers cannot edit map data', async () => {
    const r = await c.patch(`/api/events/${ev.id}/devices/drone-1`, { icon: 'triangle', color: '#eb6834', expectedIntervalSeconds: 10 });
    expect(r.body.device).toMatchObject({ icon: 'triangle', color: '#eb6834', expectedIntervalSeconds: 10 });
    expect((await c.patch(`/api/events/${ev.id}/devices/drone-1`, { latitude: 10 })).status).toBe(400);
    expect((await c.patch(`/api/events/${ev.id}/devices/drone-1`, { icon: 'skull' })).status).toBe(400);
    const st = (await c.get(`/api/events/${ev.id}/state`)).body.devices.find((d: any) => d.deviceId === 'drone-1');
    expect(st).toMatchObject({ icon: 'triangle', color: '#eb6834' });
    await c.post(`/api/events/${ev.id}/members`, { email: 'mapfeatures-observer@example.test', role: 'observer' });
    const obs = client(await login('mapfeatures-observer@example.test'));
    expect((await obs.get(`/api/events/${ev.id}/map-features`)).status).toBe(200);
    expect((await obs.post(`/api/events/${ev.id}/map-features`, { kind: 'marker', name: 'x', geometry: { type: 'Point', coordinates: [0, 0] } })).status).toBe(403);
    expect((await obs.patch(`/api/events/${ev.id}/devices/drone-1`, { color: '#000000' })).status).toBe(403);
  });
});
