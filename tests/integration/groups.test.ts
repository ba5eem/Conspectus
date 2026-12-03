import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Device groups (ADR 0022): CRUD, membership, CSV, group/device-targeted rules, analytics aggregates, permissions. */
describe('device groups', () => {
  let c: Client;
  let ev: any;
  const tok: Record<string, string> = {};
  let red: any;
  let blue: any;
  const msg = (id: string, temp: number) => ({ message_id: id, timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9, temp });

  beforeAll(async () => {
    c = client(await login('groups@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'groups', slug: uniq('grp'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const csv = await c.post(`/api/events/${ev.id}/devices/csv`, 'device_id,group\nr1,Red team\nr2,Red team;Night shift\nb1,Blue team\nx1,\n');
    for (const d of csv.body.created) tok[d.deviceId] = d.token;
  });
  afterAll(async () => { await destroyAll(c); });

  it('CSV upload creates groups and memberships; devices and map state show them', async () => {
    const groups = (await c.get(`/api/events/${ev.id}/groups`)).body.groups;
    expect(groups.map((g: any) => [g.name, g.devices])).toEqual([['Blue team', ['b1']], ['Night shift', ['r2']], ['Red team', ['r1', 'r2']]]);
    red = groups.find((g: any) => g.name === 'Red team');
    blue = groups.find((g: any) => g.name === 'Blue team');
    expect(red.color).toMatch(/^#[0-9a-f]{6}$/i);
    const devs = (await c.get(`/api/events/${ev.id}/devices`)).body.devices;
    expect(devs.find((d: any) => d.deviceId === 'r2').groups).toEqual(['Night shift', 'Red team']);
    expect(devs.find((d: any) => d.deviceId === 'x1').groups).toEqual([]);
    const state = (await c.get(`/api/events/${ev.id}/state`)).body;
    expect(state.groups.map((g: any) => g.name)).toEqual(['Blue team', 'Night shift', 'Red team']);
    expect(state.devices.find((d: any) => d.deviceId === 'r1').groupIds).toEqual([red.id]);
  });

  it('create, rename, recolour, set members and delete, with validation', async () => {
    const g = await c.post(`/api/events/${ev.id}/groups`, { name: 'Scouts', color: '#123abc' });
    expect(g.status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/groups`, { name: 'Scouts' })).status).toBe(409);
    expect((await c.post(`/api/events/${ev.id}/groups`, { name: '' })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/groups`, { name: 'x', color: 'red' })).status).toBe(400);
    expect((await c.patch(`/api/events/${ev.id}/groups/${g.body.group.id}`, { name: 'Scouts A', color: '#00ff00' })).body.group).toMatchObject({ name: 'Scouts A', color: '#00ff00' });
    expect((await c.put(`/api/events/${ev.id}/groups/${g.body.group.id}/devices`, { deviceIds: ['x1', 'b1'] })).body.devices).toEqual(['b1', 'x1']);
    expect((await c.put(`/api/events/${ev.id}/groups/${g.body.group.id}/devices`, { deviceIds: ['nope'] })).status).toBe(400);
    expect((await c.put(`/api/events/${ev.id}/groups/${g.body.group.id}/devices`, { deviceIds: [] })).body.devices).toEqual([]);
    expect((await c.del(`/api/events/${ev.id}/groups/${g.body.group.id}`)).status).toBe(200);
    expect((await c.del(`/api/events/${ev.id}/groups/${g.body.group.id}`)).status).toBe(404);
  });

  it('alert rules target a group or a single device; other devices do not trigger them', async () => {
    expect((await c.post(`/api/events/${ev.id}/rules`, { name: 'Red hot', field: 'temp', op: '>', threshold: 50, groupId: red.id })).status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/rules`, { name: 'x1 cold', field: 'temp', op: '<', threshold: 0, deviceId: 'x1' })).status).toBe(201);
    expect((await c.post(`/api/events/${ev.id}/rules`, { name: 'bad', field: 'temp', op: '>', threshold: 1, deviceId: 'x1', groupId: red.id })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/rules`, { name: 'bad', field: 'temp', op: '>', threshold: 1, deviceId: 'ghost' })).status).toBe(400);
    const rules = (await c.get(`/api/events/${ev.id}/rules`)).body.rules;
    expect(rules.find((r: any) => r.name === 'Red hot').target).toMatchObject({ groupId: red.id, group: 'Red team' });
    expect(rules.find((r: any) => r.name === 'x1 cold').target).toEqual({ deviceId: 'x1' });
    await ingest(ev.slug, tok.r1, msg('r1-hot', 80));
    await ingest(ev.slug, tok.b1, msg('b1-hot', 80));
    await ingest(ev.slug, tok.r2, msg('r2-cold', -5));
    await ingest(ev.slug, tok.x1, msg('x1-cold', -5));
    // Check that processing is finished before reading alerts (reading them first could return a list from
    // just before the worker's transaction committed).
    const alerts = await waitFor(async () => {
      if ((await c.get(`/api/events/${ev.id}/state`)).body.counts.pending !== 0) return null;
      return (await c.get(`/api/events/${ev.id}/alerts`)).body.alerts.filter((x: any) => x.kind === 'threshold');
    }, 15_000, 200, 'processing');
    expect(alerts.map((a: any) => a.deviceId).sort()).toEqual(['r1', 'x1']); // b1 (not Red) and r2 (not x1) stay silent
  });

  it('analytics aggregate groups for comparison', async () => {
    for (let i = 0; i < 3; i++) { await ingest(ev.slug, tok.r2, msg(`r2-${i}`, 20 + i)); await ingest(ev.slug, tok.b1, msg(`b1-${i}`, 10)); }
    const run = await c.post(`/api/events/${ev.id}/analytics/runs`, { includeTest: true });
    const res = await waitFor(async () => { const x = (await c.get(`/api/events/${ev.id}/analytics/runs/${run.body.run.id}`)).body.run; return x.status === 'done' ? x.result : null; }, 30_000, 300, 'analytics');
    const g = Object.fromEntries(res.groups.map((x: any) => [x.name, x]));
    expect(g['Red team']).toMatchObject({ devices: ['r1', 'r2'], messages: 5 });
    expect(g['Blue team']).toMatchObject({ devices: ['b1'], messages: 4 });
    expect(g['Blue team'].fieldMeans.temp).toBeCloseTo((80 + 30) / 4, 5);
    expect(res.methods.join(' ')).toMatch(/Group figures aggregate/);
  });

  it('observers see groups but cannot change them; deleting a group removes rules that target it', async () => {
    await c.post(`/api/events/${ev.id}/members`, { email: 'groups-observer@example.test', role: 'observer' });
    const obs = client(await login('groups-observer@example.test'));
    expect((await obs.get(`/api/events/${ev.id}/groups`)).body.groups).toHaveLength(3);
    expect((await obs.post(`/api/events/${ev.id}/groups`, { name: 'nope' })).status).toBe(403);
    expect((await obs.put(`/api/events/${ev.id}/groups/${red.id}/devices`, { deviceIds: [] })).status).toBe(403);
    expect((await c.del(`/api/events/${ev.id}/groups/${red.id}`)).status).toBe(200);
    expect((await c.get(`/api/events/${ev.id}/rules`)).body.rules.map((r: any) => r.name)).toEqual(['x1 cold']);
    expect((await c.get(`/api/events/${ev.id}/devices`)).body.devices.find((d: any) => d.deviceId === 'r1').groups).toEqual([]);
  });
});
