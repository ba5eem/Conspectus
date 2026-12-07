import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { client, destroyAll, eventPsql, login, uniq, waitFor, waitForState, type Client } from '../helpers.ts';
import { pseudonymFor } from '../../apps/api/src/routes/account.ts';

/** Guest location sharing (I3, ADR 0041): opt in, post positions, opt out; the owner's switch; removal. */
describe('guest location sharing', () => {
  const OWNER = 'loc-owner@example.test';
  const GUEST = 'loc-guest@example.test';
  const OTHER = 'loc-other@example.test';
  let owner: Client;
  let guest: Client;
  let other: Client;
  let ev: any;
  const base = Date.now();
  // One point every 10 s of measurement time (the free tier's minimum interval).
  const pt = (n: number, lat = 45.43, lon = 12.33) => ({ id: `p-${n}`, t: new Date(base + n * 10_000).toISOString(), lat, lon, accuracy: 6.5 });

  beforeAll(async () => {
    owner = client(await login(OWNER));
    await destroyAll(owner);
    const r = await owner.post('/api/events', { name: 'Regatta', slug: uniq('loc'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
    guest = client(await login(GUEST));
    other = client(await login(OTHER));
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: GUEST, role: 'observer' })).status).toBe(201);
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: OTHER, role: 'observer' })).status).toBe(201);
  });
  afterAll(async () => { await destroyAll(owner); });

  it('is unavailable until the event places devices on the map, and only to people with access', async () => {
    const s = await guest.get(`/api/events/${ev.id}/location-sharing`);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ available: false, reason: 'no_position_fields', sharing: false });
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' })).status).toBe(409);
    const stranger = client(await login(`${uniq('loc-stranger')}@example.test`));
    expect((await stranger.get(`/api/events/${ev.id}/location-sharing`)).status).toBe(404);

    // A schema with a required sensor field: phone positions must still be accepted.
    expect((await owner.put(`/api/events/${ev.id}/schema`, {
      fields: [{ name: 'y', type: 'number' }, { name: 'x', type: 'number' }, { name: 'temp', type: 'number', required: true }],
      mapping: { latitude: 'y', longitude: 'x' },
    })).status).toBeLessThan(300);
    const after = await guest.get(`/api/events/${ev.id}/location-sharing`);
    expect(after.body).toMatchObject({ available: true, reason: null, sharing: false });
    expect(after.body.intervalSeconds).toBeGreaterThanOrEqual(10);
  });

  it('opts in, posts positions that appear on the map under the event\'s own field names, and opts out', async () => {
    expect((await guest.post(`/api/events/${ev.id}/locations`, { points: [pt(0)] })).body.error).toBe('not_sharing');
    const on = await guest.put(`/api/events/${ev.id}/location-sharing`, { name: '  Ada (sailing)  ' });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ sharing: true, name: 'Ada (sailing)' });
    const deviceId = on.body.deviceId;
    expect(deviceId).toMatch(/^phone-[0-9a-f]{10}$/);

    const up = await guest.post(`/api/events/${ev.id}/locations`, { points: [pt(0), pt(1, 45.431, 12.331)] });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ accepted: 2, rejected: 0 });
    // A re-sent backlog is idempotent; a point too soon after another is refused by the tier interval.
    expect((await guest.post(`/api/events/${ev.id}/locations`, { points: [pt(1, 45.431, 12.331)] })).body).toMatchObject({ accepted: 0, duplicates: 1 });
    const tooSoon = await guest.post(`/api/events/${ev.id}/locations`, { points: [{ ...pt(1), id: 'p-dense', t: new Date(base + 12_000).toISOString() }] });
    expect(tooSoon.body.rejected).toBe(1);
    expect(tooSoon.body.results[0].code).toBe('reporting_interval');

    // The event worker places readings on the map shortly after they are stored.
    const d = await waitFor(async () => {
      const m = await owner.get(`/api/events/${ev.id}/state`);
      const x = m.body.devices.find((x: any) => x.deviceId === deviceId);
      return x?.position?.lat === 45.431 ? x : null;
    }, 30_000, 500, 'phone position on the map');
    expect(d.name).toBe('Ada (sailing)');
    expect(d.values).toMatchObject({ y: 45.431, x: 12.331, accuracy_m: 6.5 });
    expect(d.position).toMatchObject({ lat: 45.431, lon: 12.331 });

    const shares = await owner.get(`/api/events/${ev.id}/location-shares`);
    expect(shares.body.allowed).toBe(true);
    expect(shares.body.shares).toEqual([expect.objectContaining({ deviceId, email: GUEST, stoppedAt: null })]);
    expect((await guest.get(`/api/events/${ev.id}/location-shares`)).status).toBe(403);

    expect((await guest.del(`/api/events/${ev.id}/location-sharing`)).body).toEqual({ sharing: false });
    expect((await guest.get(`/api/events/${ev.id}/location-sharing`)).body.sharing).toBe(false);
    expect((await guest.post(`/api/events/${ev.id}/locations`, { points: [pt(5)] })).body.error).toBe('not_sharing');
    // Past readings stay; the device is revoked so it no longer counts against the device limit.
    const later = await owner.get(`/api/events/${ev.id}/state`);
    const gone = later.body.devices.find((x: any) => x.deviceId === deviceId);
    expect(gone?.revoked ?? true).toBe(true);
    const audit = await owner.get(`/api/events/${ev.id}/audit`);
    expect(audit.body.entries?.map((e: any) => e.action) ?? JSON.stringify(audit.body)).toEqual(expect.arrayContaining(['location.sharing_started', 'location.sharing_stopped']));
  });

  it('rejects malformed points', async () => {
    await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' });
    for (const bad of [{ ...pt(20), lat: 91 }, { ...pt(20), t: 'yesterday' }, { ...pt(20), id: 'has space' }]) {
      expect((await guest.post(`/api/events/${ev.id}/locations`, { points: [bad] })).status).toBe(400);
    }
    expect((await guest.post(`/api/events/${ev.id}/locations`, { points: [] })).status).toBe(400);
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: '' })).status).toBe(400);
    await guest.del(`/api/events/${ev.id}/location-sharing`);
  });

  it('the owner can switch sharing off for the event, which stops every share', async () => {
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' })).status).toBe(200);
    expect((await other.put(`/api/events/${ev.id}/location-sharing`, { name: 'Bo' })).status).toBe(200);
    expect((await guest.patch(`/api/events/${ev.id}/location-shares`, { allowed: false })).status).toBe(403);
    const off = await owner.patch(`/api/events/${ev.id}/location-shares`, { allowed: false });
    expect(off.body).toEqual({ allowed: false, stopped: 2 });
    const s = await other.get(`/api/events/${ev.id}/location-sharing`);
    expect(s.body).toMatchObject({ available: false, reason: 'sharing_off', sharing: false });
    expect((await other.post(`/api/events/${ev.id}/locations`, { points: [pt(30)] })).body.error).toBe('sharing_off');
    expect((await other.put(`/api/events/${ev.id}/location-sharing`, { name: 'Bo' })).status).toBe(409);
    expect((await owner.get(`/api/events/${ev.id}`)).body.event.guestLocationSharing).toBe(false);
    expect((await owner.patch(`/api/events/${ev.id}/location-shares`, { allowed: true })).body).toEqual({ allowed: true, stopped: 0 });
    expect((await other.get(`/api/events/${ev.id}/location-sharing`)).body).toMatchObject({ available: true, sharing: false });
  });

  it('removing a guest from the event stops their sharing', async () => {
    expect((await other.put(`/api/events/${ev.id}/location-sharing`, { name: 'Bo' })).status).toBe(200);
    expect((await owner.del(`/api/events/${ev.id}/members/${OTHER}`)).status).toBe(200);
    expect((await other.post(`/api/events/${ev.id}/locations`, { points: [pt(40)] })).status).toBe(404);
    const shares = await owner.get(`/api/events/${ev.id}/location-shares`);
    expect(shares.body.shares.filter((s: any) => s.email === OTHER && !s.stoppedAt)).toEqual([]);
  });

  const anon = async (path: string) => { const r = await fetch(`${process.env.API_URL ?? 'http://api:3000'}${path}`); return { status: r.status, body: (await r.json().catch(() => ({}))) as any }; };

  it('a participant who shares their location never appears on the public page (#56)', async () => {
    await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'private' });
    const on = await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' });
    expect(on.status).toBe(200);
    const deviceId = on.body.deviceId;
    await guest.post(`/api/events/${ev.id}/locations`, { points: [{ ...pt(100), id: 'pub-1' }] });
    const tok = (await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'buoy-pub' })).body.device.token;
    await fetch(`${process.env.API_URL ?? 'http://api:3000'}/api/v1/ingest/${ev.slug}/telemetry`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` }, body: JSON.stringify({ message_id: 'b1', timestamp: new Date().toISOString(), y: 45.5, x: 12.4, temp: 20 }) });
    // the team sees the participant
    await waitFor(async () => (await owner.get(`/api/events/${ev.id}/state`)).body.devices.find((d: any) => d.deviceId === deviceId)?.position, 30_000, 500, 'phone on the team map');
    // private → public while sharing: the public page shows the ordinary device, not the participant
    expect((await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'public', public: { fields: [], alerts: true } })).status).toBe(200);
    const pub = await waitFor(async () => { const r = (await anon(`/api/public/events/${ev.slug}/state`)).body; return r.devices?.some((d: any) => d.deviceId === 'buoy-pub') ? r : null; }, 30_000, 500, 'public state');
    expect(pub.devices.map((d: any) => d.deviceId)).not.toContain(deviceId);
    expect(pub.alerts.map((a: any) => a.deviceId)).not.toContain(deviceId);
    expect((await anon(`/api/public/events/${ev.slug}`)).body.disclosure.join(' ')).toMatch(/people sharing their phone/);
    // after stopping (revoked) and after sharing again, still never public
    await guest.del(`/api/events/${ev.id}/location-sharing`);
    expect((await anon(`/api/public/events/${ev.slug}/state`)).body.devices.map((d: any) => d.deviceId)).not.toContain(deviceId);
    await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' });
    expect((await anon(`/api/public/events/${ev.slug}/state`)).body.devices.map((d: any) => d.deviceId)).not.toContain(deviceId);
    await guest.del(`/api/events/${ev.id}/location-sharing`);
    await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'private' });
  });

  it('sharing transitions are idempotent and interrupted ones converge (#60)', async () => {
    // repeated and concurrent opt-ins converge on one device
    const results = await Promise.all([1, 2, 3].map(() => guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const ids = new Set(results.map((r) => r.body.deviceId));
    expect(ids.size).toBe(1);
    const [deviceId] = [...ids];
    expect(Number(await eventPsql(ev.id, `SELECT count(*) FROM devices WHERE device_key LIKE 'phone-%' AND revoked_at IS NULL AND device_key = '${deviceId}'`))).toBe(1);
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada again' })).body.deviceId).toBe(deviceId);
    // repeated opt-outs are harmless
    expect((await guest.del(`/api/events/${ev.id}/location-sharing`)).body).toEqual({ sharing: false });
    expect((await guest.del(`/api/events/${ev.id}/location-sharing`)).body).toEqual({ sharing: false });
    expect(await eventPsql(ev.id, `SELECT revoked_at IS NOT NULL FROM devices WHERE device_key = '${deviceId}'`)).toBe('t');

    // interrupted start: the device was reactivated but the share was never recorded → reconciled to revoked
    await eventPsql(ev.id, `UPDATE devices SET revoked_at = NULL WHERE device_key = '${deviceId}'`);
    expect((await guest.get(`/api/events/${ev.id}/location-sharing`)).body.sharing).toBe(false);
    expect(await eventPsql(ev.id, `SELECT revoked_at IS NOT NULL FROM devices WHERE device_key = '${deviceId}'`)).toBe('t');

    // interrupted stop the other way: the share says active but the device is gone → reconciled to stopped
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' })).body.sharing).toBe(true);
    await eventPsql(ev.id, `UPDATE devices SET revoked_at = now() WHERE device_key = '${deviceId}'`);
    expect((await guest.get(`/api/events/${ev.id}/location-sharing`)).body.sharing).toBe(false);
    // and opting in again reactivates the same device, once
    expect((await guest.put(`/api/events/${ev.id}/location-sharing`, { name: 'Ada' })).body).toMatchObject({ sharing: true, deviceId });
    expect(await eventPsql(ev.id, `SELECT revoked_at IS NULL FROM devices WHERE device_key = '${deviceId}'`)).toBe('t');
    await guest.del(`/api/events/${ev.id}/location-sharing`);
  });

  it('account deletion keeps the team\'s records readable under a pseudonym, and the phone stays off public pages (#78)', async () => {
    const email = `${uniq('loc-leaver')}@example.test`;
    const leaver = client(await login(email));
    expect((await owner.post(`/api/events/${ev.id}/members`, { email, role: 'admin' })).status).toBe(201);
    const on = await leaver.put(`/api/events/${ev.id}/location-sharing`, { name: 'Real Name' });
    const deviceId = on.body.deviceId;
    const note = await leaver.post(`/api/events/${ev.id}/annotations`, { at: new Date().toISOString(), text: 'Wind picked up' });
    expect(note.status).toBe(201);
    const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
    const [{ id: uid }] = await sql`SELECT id FROM users WHERE email = ${email}`;
    await sql.end();
    expect((await leaver.post('/api/account/delete', { email })).status).toBe(200);
    const alias = pseudonymFor(uid);
    // the team still reads the annotation, attributed to the pseudonym; nothing names the person
    const notes = (await owner.get(`/api/events/${ev.id}/annotations`)).body.annotations;
    const kept = notes.find((n: any) => n.text === 'Wind picked up');
    expect(kept).toBeTruthy();
    expect(JSON.stringify(kept)).not.toContain(email);
    expect(JSON.stringify(kept)).toContain(alias);
    expect(await eventPsql(ev.id, `SELECT name FROM devices WHERE device_key = '${deviceId}'`)).toBe(alias);
    expect(await eventPsql(ev.id, `SELECT count(*) FROM annotations WHERE created_by = '${email}'`)).toBe('0');
    // the share record survives without the person, so the phone stays off the public page
    await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'public', public: { fields: [], alerts: false } });
    expect((await anon(`/api/public/events/${ev.slug}/state`)).body.devices.map((d: any) => d.deviceId)).not.toContain(deviceId);
    const shares = (await owner.get(`/api/events/${ev.id}/location-shares`)).body.shares;
    expect(shares.find((s: any) => s.deviceId === deviceId)).toBeUndefined(); // listing joins people; the pseudonymized row isn't a person
    await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'private' });
  });
});
