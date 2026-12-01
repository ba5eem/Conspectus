import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { API, MAILPIT, client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client } from '../helpers.ts';

/** Collaborator roles (ADR 0017): owner, event administrator, event observer; invite, change, revoke. */
describe('collaborator roles', () => {
  const OWNER = 'collab-owner@example.test';
  const ADMIN = 'collab-admin@example.test';
  const OBS = 'collab-observer@example.test';
  let owner: Client;
  let admin: Client;
  let obs: Client;
  let obsCookie: string;
  let stranger: Client;
  let ev: any;

  beforeAll(async () => {
    owner = client(await login(OWNER));
    await destroyAll(owner);
    const r = await owner.post('/api/events', { name: 'Shared survey', slug: uniq('team'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
    await owner.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const d = await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'team-1' });
    await ingest(ev.slug, d.body.device.token, { message_id: 'x1', timestamp: new Date().toISOString(), lat: 10.3, lon: 123.9 });
    admin = client(await login(ADMIN));
    obsCookie = await login(OBS);
    obs = client(obsCookie);
    stranger = client(await login('collab-stranger@example.test'));
  });
  afterAll(async () => { await destroyAll(owner); });

  it('owner invites by email; the invitee is emailed and sees the event with its role', async () => {
    expect((await stranger.get(`/api/events/${ev.id}`)).status).toBe(404);
    const t = Date.now();
    const a = await owner.post(`/api/events/${ev.id}/members`, { email: 'Collab-Admin@Example.test', role: 'admin' });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ member: { email: ADMIN, role: 'admin' }, emailSent: true });
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: OBS, role: 'observer' })).status).toBe(201);
    const mail = await waitFor(async () => {
      const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${ADMIN}" subject:invited`)}`);
      const b: any = await res.json();
      return (b.messages ?? []).find((m: any) => new Date(m.Created).getTime() >= t - 2000) ?? null;
    }, 20_000, 300, 'invitation email');
    expect(mail.Subject).toContain('Shared survey');
    expect(mail.Snippet).toMatch(/event administrator/);

    const list = (await obs.get('/api/events')).body.events;
    expect(list.find((e: any) => e.id === ev.id)).toMatchObject({ role: 'observer' });
    expect((await admin.get(`/api/events/${ev.id}`)).body.event.role).toBe('admin');
    expect((await owner.get(`/api/events/${ev.id}`)).body.event.role).toBe('owner');
    expect((await obs.get(`/api/events/by-slug/${ev.slug}`)).body.id).toBe(ev.id);
  });

  it('observer: read-only dashboard, no changes, no raw exports, no credentials', async () => {
    for (const p of ['state', 'alerts', 'geofences', 'rules', 'schema', 'devices', 'rejected', 'telemetry?device=team-1', 'history/summary', 'history/tracks', 'annotations', 'analytics', 'reports']) {
      expect((await obs.get(`/api/events/${ev.id}/${p}`)).status, p).toBe(200);
    }
    expect((await obs.get(`/api/events/${ev.id}/devices`)).body.devices[0].tokenPrefix).toBeNull();
    expect((await owner.get(`/api/events/${ev.id}/devices`)).body.devices[0].tokenPrefix).toMatch(/^cxd_/);
    const denied: [string, () => Promise<{ status: number }>][] = [
      ['add device', () => obs.post(`/api/events/${ev.id}/devices`, { deviceId: 'nope' })],
      ['revoke device', () => obs.post(`/api/events/${ev.id}/devices/team-1/revoke`)],
      ['schema', () => obs.put(`/api/events/${ev.id}/schema`, { fields: [] })],
      ['geofence', () => obs.post(`/api/events/${ev.id}/geofences`, { name: 'g', coordinates: [[0, 0], [1, 0], [1, 1]] })],
      ['rule', () => obs.post(`/api/events/${ev.id}/rules`, { name: 'r', field: 'lat', op: '>', threshold: 1 })],
      ['annotation', () => obs.post(`/api/events/${ev.id}/annotations`, { at: new Date().toISOString(), text: 'x' })],
      ['analytics run', () => obs.post(`/api/events/${ev.id}/analytics/runs`, {})],
      ['report', () => obs.post(`/api/events/${ev.id}/reports`, {})],
      ['archive', () => obs.post(`/api/events/${ev.id}/archives`, {})],
      ['archive list', () => obs.get(`/api/events/${ev.id}/archives`)],
      ['integrations', () => obs.get(`/api/events/${ev.id}/integrations`)],
      ['export jsonl', () => obs.get(`/api/events/${ev.id}/export.jsonl`)],
      ['export csv', () => obs.get(`/api/events/${ev.id}/export.csv`)],
      ['export geojson', () => obs.get(`/api/events/${ev.id}/export.geojson`)],
      ['team', () => obs.get(`/api/events/${ev.id}/members`)],
      ['invite', () => obs.post(`/api/events/${ev.id}/members`, { email: 'x@example.test', role: 'admin' })],
      ['destroy', () => obs.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })],
    ];
    for (const [name, call] of denied) expect((await call()).status, name).toBe(403);
    const r = await obs.post(`/api/events/${ev.id}/devices`, { deviceId: 'nope' });
    expect((r as any).body).toMatchObject({ error: 'forbidden', role: 'observer' });
  });

  it('administrator: manages the event but not the team or its destruction', async () => {
    expect((await admin.post(`/api/events/${ev.id}/devices`, { deviceId: 'admin-added' })).status).toBe(201);
    expect((await admin.post(`/api/events/${ev.id}/annotations`, { at: new Date().toISOString(), text: 'by admin' })).status).toBe(201);
    expect((await admin.post(`/api/events/${ev.id}/integrations`, { kind: 'ttn', name: 'x' })).status).toBe(201);
    expect((await admin.raw(`/api/events/${ev.id}/export.csv`)).status).toBe(200);
    expect((await admin.post(`/api/events/${ev.id}/analytics/runs`, {})).status).toBe(202);
    const team = await admin.get(`/api/events/${ev.id}/members`);
    expect(team.status).toBe(200);
    expect(team.body).toMatchObject({ owner: OWNER });
    expect(team.body.members.map((m: any) => m.email).sort()).toEqual([ADMIN, OBS]);
    expect((await admin.post(`/api/events/${ev.id}/members`, { email: 'x@example.test', role: 'observer' })).status).toBe(403);
    expect((await admin.del(`/api/events/${ev.id}/members/${encodeURIComponent(OBS)}`)).status).toBe(403);
    expect((await admin.get(`/api/events/${ev.id}/audit`)).status).toBe(403);
    expect((await admin.post(`/api/events/${ev.id}/destroy`, { confirmSlug: ev.slug })).status).toBe(403);
  });

  it('invite validation, role change takes effect immediately, revoke removes access and closes the live socket', async () => {
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: OWNER, role: 'admin' })).status).toBe(400);
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: 'not-an-email', role: 'admin' })).status).toBe(400);
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: 'x@example.test', role: 'owner' })).status).toBe(400);
    expect((await owner.patch(`/api/events/${ev.id}/members/${encodeURIComponent('nobody@example.test')}`, { role: 'admin' })).status).toBe(404);

    // Observer → admin and back, effective on the next request.
    expect((await owner.patch(`/api/events/${ev.id}/members/${encodeURIComponent(OBS)}`, { role: 'admin' })).status).toBe(200);
    expect((await obs.post(`/api/events/${ev.id}/annotations`, { at: new Date().toISOString(), text: 'now admin' })).status).toBe(201);
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: OBS, role: 'observer' })).status).toBe(200); // re-invite updates role
    expect((await obs.post(`/api/events/${ev.id}/annotations`, { at: new Date().toISOString(), text: 'x' })).status).toBe(403);

    // Live dashboard socket for the observer, then revoke.
    const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/api/events/${ev.id}/live`, { headers: { cookie: obsCookie, origin: new URL(API).origin } });
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    await new Promise<void>((res, rej) => { ws.once('message', () => res()); ws.once('error', rej); });
    expect((await owner.del(`/api/events/${ev.id}/members/${encodeURIComponent(OBS)}`)).status).toBe(200);
    expect(await closed).toBe(4401);
    expect((await obs.get(`/api/events/${ev.id}`)).status).toBe(404);
    expect((await obs.get('/api/events')).body.events.find((e: any) => e.id === ev.id)).toBeUndefined();

    const audit = (await owner.get(`/api/events/${ev.id}/audit`)).body.entries.map((e: any) => `${e.action}:${e.detail.email ?? ''}`);
    expect(audit).toEqual(expect.arrayContaining([`member.invited:${ADMIN}`, `member.invited:${OBS}`, `member.role_changed:${OBS}`, `member.revoked:${OBS}`]));
  });

  it('owner-only team endpoints are 404 for strangers (no existence leak)', async () => {
    expect((await stranger.get(`/api/events/${ev.id}/members`)).status).toBe(404);
    expect((await stranger.post(`/api/events/${ev.id}/members`, { email: 'a@example.test', role: 'admin' })).status).toBe(404);
  });
});
