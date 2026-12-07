import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, destroyAll, LIFECYCLE, lifecycleBudget, login, uniq, waitFor, waitForState, type Client } from '../helpers.ts';

/** Event templates (ADR 0023): built-in starters, save an event as a template, create from it. */
describe('event templates', () => {
  let c: Client;
  const mk = (extra: object) => c.post('/api/events', { name: 'tpl', slug: uniq('tpl'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, ...extra });
  const applied = (id: string) => waitFor(async () => { const e = (await c.get(`/api/events/${id}`)).body.event; return e.template?.appliedAt ? e : null; }, LIFECYCLE.applyMs, 500, 'template applied');
  const provisioned = (id: string) => waitForState(c, id, ['preflight', 'active'], LIFECYCLE.provisionMs);
  const teardown = () => destroyAll(c, LIFECYCLE.teardownMs);

  beforeAll(async () => { c = client(await login('templates@example.test')); await destroyAll(c); });
  afterAll(async () => { await destroyAll(c); });

  it('lists the built-in starter templates (four from the demo scenarios, plus GPS tracking and weather stations since S23)', async () => {
    const t = (await c.get('/api/templates')).body.templates;
    const builtIn = t.filter((x: any) => x.builtIn);
    expect(builtIn.map((x: any) => x.id)).toEqual(['builtin-drones', 'builtin-environment', 'builtin-robots', 'builtin-search-rescue', 'builtin-gps-tracking', 'builtin-weather-station']);
    expect(builtIn[0].contents).toMatchObject({ geofences: 1, rules: 1, groups: 0 });
    expect(builtIn[0].contents.fields).toBeGreaterThan(3);
  });

  it('a built-in template sets up a new event once its database exists', async () => {
    const r = await mk({ templateId: 'builtin-drones' });
    expect(r.status).toBe(201);
    expect(r.body.event.template).toEqual({ name: 'Drone search exercise', appliedAt: null });
    expect(r.body.event.mapCenter).toMatchObject({ lat: 45.4399, lon: 12.3263, zoom: 13 }); // from the template (Venice)
    await provisioned(r.body.event.id);
    await applied(r.body.event.id);
    const schema = (await c.get(`/api/events/${r.body.event.id}/schema`)).body.schema;
    expect(schema.definition.fields.map((f: any) => f.name)).toEqual(expect.arrayContaining(['battery', 'altitude', 'mode']));
    expect((await c.get(`/api/events/${r.body.event.id}/geofences`)).body.geofences.map((g: any) => g.name)).toEqual(['No-fly zone']);
    expect((await c.get(`/api/events/${r.body.event.id}/rules`)).body.rules.map((x: any) => x.name)).toEqual(['Low battery']);
    expect((await c.get(`/api/events/${r.body.event.id}/devices`)).body.devices).toEqual([]); // devices are never templated
    await teardown();
  }, lifecycleBudget({ provisions: 1, applies: 1, teardowns: 1 }));

  it('saves an event as a template (with groups and group rules) and recreates it', async () => {
    const a = (await mk({ mapCenter: { lat: 1.5, lon: 2.5, zoom: 9 }, timezone: 'Europe/Berlin' })).body.event;
    await provisioned(a.id);
    await c.put(`/api/events/${a.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const g = (await c.post(`/api/events/${a.id}/groups`, { name: 'North', color: '#112233' })).body.group;
    await c.post(`/api/events/${a.id}/devices`, { deviceId: 'n1' });
    await c.put(`/api/events/${a.id}/groups/${g.id}/devices`, { deviceIds: ['n1'] });
    await c.post(`/api/events/${a.id}/geofences`, { name: 'Camp', coordinates: [[2.5, 1.5], [2.51, 1.5], [2.51, 1.51], [2.5, 1.51]] });
    await c.post(`/api/events/${a.id}/rules`, { name: 'North hot', field: 'temp', op: '>', threshold: 40, groupId: g.id });
    await c.post(`/api/events/${a.id}/rules`, { name: 'n1 only', field: 'temp', op: '<', threshold: 0, deviceId: 'n1' }); // device rules aren't templated
    // Locations need explicit consent (SPEC §18): refused without it, stripped when not requested.
    expect((await c.post(`/api/events/${a.id}/save-template`, { name: 'x', includeLocations: true })).status).toBe(400);
    const noLoc = await c.post(`/api/events/${a.id}/save-template`, { name: 'No locations' });
    expect(noLoc.body.template.contents).toMatchObject({ geofences: 0, mapCenter: null });
    await c.del(`/api/templates/${noLoc.body.template.id}`);
    const saved = await c.post(`/api/events/${a.id}/save-template`, { name: 'Northern survey', description: 'Reusable setup', includeLocations: true, locationConsent: true });
    expect(saved.status).toBe(201);
    expect(saved.body.template.contents).toMatchObject({ fields: 3, groups: 1, geofences: 1, rules: 1, timezone: 'Europe/Berlin', mapCenter: { lat: 1.5, lon: 2.5, zoom: 9 } });
    expect((await c.post(`/api/events/${a.id}/save-template`, { name: '' })).status).toBe(400);
    await teardown();

    const b = (await mk({ templateId: saved.body.template.id })).body.event;
    expect(b.mapCenter).toMatchObject({ lat: 1.5, lon: 2.5 });
    await provisioned(b.id);
    await applied(b.id);
    const groups = (await c.get(`/api/events/${b.id}/groups`)).body.groups;
    expect(groups).toEqual([expect.objectContaining({ name: 'North', color: '#112233', devices: [] })]);
    const rules = (await c.get(`/api/events/${b.id}/rules`)).body.rules;
    expect(rules.map((x: any) => [x.name, x.target?.group ?? null])).toEqual([['North hot', 'North']]);
    expect((await c.get(`/api/events/${b.id}/geofences`)).body.geofences.map((x: any) => x.name)).toEqual(['Camp']);
  }, lifecycleBudget({ provisions: 2, applies: 1, teardowns: 1 }));

  it("templates are private to their owner; unknown templates are refused; owners can delete theirs", async () => {
    const mine = (await c.get('/api/templates')).body.templates.find((x: any) => !x.builtIn);
    const other = client(await login('templates-other@example.test'));
    expect((await other.get('/api/templates')).body.templates.some((x: any) => x.id === mine.id)).toBe(false);
    expect((await other.get(`/api/templates/${mine.id}`)).status).toBe(404);
    expect((await other.post('/api/events', { name: 'x', slug: uniq('x'), startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 90000_000), templateId: mine.id })).status).toBe(404);
    expect((await c.post('/api/events', { name: 'x', slug: uniq('x'), startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 90000_000), templateId: 'builtin-nope' })).status).toBe(404);
    expect((await other.del(`/api/templates/${mine.id}`)).status).toBe(404);
    expect((await c.del(`/api/templates/${mine.id}`)).status).toBe(200);
    expect((await c.get('/api/templates')).body.templates.some((x: any) => x.id === mine.id)).toBe(false);
  });
});
