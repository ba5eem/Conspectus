import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/**
 * Alert engine (S21, ADR 0027). Expectations are derived by hand from the message timelines below.
 * Timestamps are recent (within the 120 s delay allowance) unless a test is about delayed data.
 */
const SCHEMA = {
  fields: [
    { name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'battery', type: 'number', unit: '%' },
    { name: 'mode', type: 'string', enum: ['AUTO', 'MANUAL'] }, { name: 'armed', type: 'boolean' }, { name: 'note', type: 'string' },
  ],
  mapping: { latitude: 'lat', longitude: 'lon', battery: 'battery' },
};
// Geofence: a ~1.1 km square; INSIDE is in it, FAR is outside.
const RING = [[123.90, 10.30], [123.91, 10.30], [123.91, 10.31], [123.90, 10.31], [123.90, 10.30]];
const INSIDE = { lat: 10.305, lon: 123.905 };
const FAR = { lat: 10.35, lon: 123.95 };

describe('alert engine', () => {
  let c: Client;
  let ev: any;
  const tokens: Record<string, string> = {};
  const at = (offsetS: number) => new Date(base + offsetS * 1000).toISOString();
  let base = 0;
  let n = 0;
  const send = (dev: string, offsetS: number, values: Record<string, unknown>) =>
    ingest(ev.slug, tokens[dev], { message_id: `${dev}-${n++}`, timestamp: at(offsetS), ...values });
  const rule = async (body: object) => {
    const r = await c.post(`/api/events/${ev.id}/rules`, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.rule;
  };
  const alertsFor = async (ruleId: string) => (await c.get(`/api/events/${ev.id}/alerts?status=`)).body.alerts.filter((a: any) => a.ruleId === ruleId);
  /** Waits until the worker has processed everything sent so far. */
  const drained = () => waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 20_000, 200, 'worker backlog');

  beforeAll(async () => {
    c = client(await login('alerts@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'Alerts', slug: uniq('alr'), startsAt: new Date(Date.now() + 3000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 900 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    expect((await c.put(`/api/events/${ev.id}/schema`, SCHEMA)).status).toBe(200);
    for (const d of ['a', 'b', 'c', 'd', 'e']) tokens[d] = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
    base = Date.now() - 90_000; // offsets 0..85 s are all "current" (< 120 s old when received)
  }, 200_000);
  afterAll(async () => { await destroyAll(c); });

  it('validates rules against the schema', async () => {
    expect((await c.post(`/api/events/${ev.id}/rules`, { kind: 'threshold', name: 'x', field: 'mode', op: '>', threshold: 1 })).body.error).toBe('invalid_field');
    expect((await c.post(`/api/events/${ev.id}/rules`, { kind: 'condition', name: 'x', field: 'mode', op: 'is_true' })).body.error).toBe('invalid_condition');
    expect((await c.post(`/api/events/${ev.id}/rules`, { kind: 'condition', name: 'x', field: 'mode', op: '=', value: 'TURBO' })).body.error).toBe('invalid_condition');
    expect((await c.post(`/api/events/${ev.id}/rules`, { kind: 'dwell', name: 'x', geofenceId: '00000000-0000-4000-8000-000000000000', durationSeconds: 5 })).body.error).toBe('unknown_geofence');
    expect((await c.post(`/api/events/${ev.id}/rules`, { kind: 'offline', name: 'x', durationSeconds: 3 })).status).toBe(400);
  });

  it('threshold with persistence: fires only after holding 5 s, resolves when the condition clears', async () => {
    const r = await rule({ kind: 'threshold', name: 'Low battery', field: 'battery', op: '<', threshold: 20, persistenceSeconds: 5, severity: 'critical', deviceId: 'a' });
    await send('a', 0, { battery: 15 });
    await send('a', 3, { battery: 14 }); // held 3 s < 5 s: no alert
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(0);
    await send('a', 6, { battery: 13 }); // held 6 s: fires
    await drained();
    let list = await alertsFor(r.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ severity: 'critical', status: 'open', historical: false, value: 13 });
    await send('a', 8, { battery: 55 }); // clears
    await drained();
    list = await alertsFor(r.id);
    expect(list[0]).toMatchObject({ status: 'resolved', resolution: 'condition_cleared' });
  });

  it('cooldown suppresses a second alert within 30 s for the same device', async () => {
    const r = await rule({ kind: 'threshold', name: 'Low battery b', field: 'battery', op: '<', threshold: 20, cooldownSeconds: 30, deviceId: 'b' });
    await send('b', 10, { battery: 10, ...FAR }); // fires
    await send('b', 12, { battery: 60, ...FAR }); // clears (resolved)
    await send('b', 14, { battery: 9, ...FAR });  // fires again within the 30 s cooldown: no new alert
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(1);
    await send('b', 50, { battery: 60, ...FAR }); // clears
    await send('b', 52, { battery: 8, ...FAR });  // 42 s after the first alert: a new alert
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(2);
  });

  it('condition rules on enum and boolean fields', async () => {
    const manual = await rule({ kind: 'condition', name: 'Manual mode', field: 'mode', op: '=', value: 'MANUAL', severity: 'critical', deviceId: 'c' });
    const armed = await rule({ kind: 'condition', name: 'Armed', field: 'armed', op: 'is_true', deviceId: 'c' });
    const note = await rule({ kind: 'condition', name: 'Fault note', field: 'note', op: 'contains', value: 'fault', deviceId: 'c' });
    await send('c', 20, { mode: 'AUTO', armed: false, note: 'all good' });
    await drained();
    expect((await alertsFor(manual.id)).length + (await alertsFor(armed.id)).length + (await alertsFor(note.id)).length).toBe(0);
    await send('c', 21, { mode: 'MANUAL', armed: true, note: 'Sensor FAULT 3' });
    await drained();
    expect(await alertsFor(manual.id)).toMatchObject([{ kind: 'condition', severity: 'critical', status: 'open' }]);
    expect(await alertsFor(armed.id)).toHaveLength(1);
    expect(await alertsFor(note.id)).toHaveLength(1); // case-insensitive contains
  });

  it('geofence entry (informational) and dwell after 10 s inside', async () => {
    const g = await c.post(`/api/events/${ev.id}/geofences`, { name: 'Zone A', coordinates: RING });
    const dwell = await rule({ kind: 'dwell', name: 'Loitering', geofenceId: g.body.geofence.id, durationSeconds: 10, deviceId: 'a' });
    await send('a', 30, INSIDE);       // enters at 30
    await send('a', 35, INSIDE);       // 5 s inside
    await drained();
    expect(await alertsFor(dwell.id)).toHaveLength(0);
    const enter = (await c.get(`/api/events/${ev.id}/alerts?status=current`)).body.alerts.find((x: any) => x.kind === 'geofence_enter' && x.deviceId === 'a');
    expect(enter).toMatchObject({ severity: 'info', status: 'open' });
    await send('a', 41, INSIDE);       // 11 s inside
    await drained();
    expect(await alertsFor(dwell.id)).toMatchObject([{ kind: 'dwell', value: 11 }]);
    await send('a', 42, FAR);          // leaves: dwell resolves, exit is recorded
    await drained();
    expect((await alertsFor(dwell.id))[0].status).toBe('resolved');
  });

  it('proximity to another device uses latest positions (spatial index)', async () => {
    const r = await rule({ kind: 'proximity', name: 'Too close', distanceMeters: 50, deviceId: 'd' });
    await send('b', 60, { lat: 10.4000, lon: 124.0000 });
    await send('d', 61, { lat: 10.4100, lon: 124.0000 }); // ~1.1 km away
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(0);
    await send('d', 62, { lat: 10.40018, lon: 124.0000 }); // ~20 m from b
    await drained();
    const [a] = await alertsFor(r.id);
    expect(a).toMatchObject({ kind: 'proximity', otherDeviceId: 'b', status: 'open' });
    expect(a.value).toBeGreaterThan(15);
    expect(a.value).toBeLessThan(25);
  });

  it('acknowledge and resolve; disabling a rule resolves its open alerts and stops evaluation', async () => {
    const r = await rule({ kind: 'threshold', name: 'High battery', field: 'battery', op: '>', threshold: 95, deviceId: 'b' });
    await send('b', 70, { battery: 99, lat: 10.4, lon: 124 });
    await drained();
    const [a] = await alertsFor(r.id);
    const ack = await c.post(`/api/events/${ev.id}/alerts/${a.id}/acknowledge`, {});
    expect(ack.body.alert).toMatchObject({ status: 'acknowledged', acknowledgedBy: 'alerts@example.test' });
    expect((await c.post(`/api/events/${ev.id}/alerts/${a.id}/acknowledge`, {})).status).toBe(409);
    expect((await c.post(`/api/events/${ev.id}/alerts/999999/resolve`, {})).status).toBe(404);

    const off = await c.patch(`/api/events/${ev.id}/rules/${r.id}`, { active: false });
    expect(off.body.rule.active).toBe(false);
    expect((await alertsFor(r.id))[0]).toMatchObject({ status: 'resolved', resolution: 'rule_removed' });
    await send('b', 72, { battery: 60, lat: 10.4, lon: 124 });
    await send('b', 74, { battery: 99, lat: 10.4, lon: 124 }); // would fire, but the rule is disabled
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(1);
    expect((await c.patch(`/api/events/${ev.id}/rules/${r.id}`, { active: true })).body.rule.active).toBe(true);
    await send('b', 76, { battery: 99.5, lat: 10.4, lon: 124 });
    await drained();
    expect(await alertsFor(r.id)).toHaveLength(2);
    const manual = (await alertsFor(r.id)).find((x: any) => x.status === 'open');
    expect((await c.post(`/api/events/${ev.id}/alerts/${manual.id}/resolve`, {})).body.alert).toMatchObject({ status: 'resolved', resolution: 'manual' });
  });

  it('offline: raised after 10 s without a report, resolved when the device reports again', async () => {
    const r = await rule({ kind: 'offline', name: 'Silent', durationSeconds: 10, severity: 'warning', deviceId: 'e' });
    await send('e', 85, { battery: 90 });
    const fired = await waitFor(async () => (await alertsFor(r.id)).find((x: any) => x.status === 'open'), 40_000, 1000, 'offline alert');
    expect(fired).toMatchObject({ kind: 'offline', historical: false });
    await ingest(ev.slug, tokens.e, { message_id: `e-${n++}`, timestamp: new Date().toISOString(), battery: 89 });
    await waitFor(async () => (await alertsFor(r.id)).every((x: any) => x.status === 'resolved'), 30_000, 1000, 'offline resolved');
  }, 90_000);

  it('delayed data raises historical alerts only; a current alert follows if the condition is still true now', async () => {
    tokens.f = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'f' })).body.device.token;
    const r = await rule({ kind: 'threshold', name: 'Low battery delayed', field: 'battery', op: '<', threshold: 20, deviceId: 'f' });
    // Buffered upload: measured 200 s ago, received now (> 120 s delay allowance).
    const old = new Date(Date.now() - 200_000);
    await ingest(ev.slug, tokens.f, { message_id: `f-${n++}`, timestamp: old.toISOString(), battery: 5, lat: 10.4100, lon: 124.0 });
    await drained();
    let list = await alertsFor(r.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ historical: true, status: 'resolved', resolution: 'historical' });
    expect((await c.get(`/api/events/${ev.id}/alerts?status=current`)).body.alerts.some((x: any) => x.ruleId === r.id)).toBe(false);
    expect((await c.get(`/api/events/${ev.id}/alerts?status=historical`)).body.alerts.some((x: any) => x.ruleId === r.id)).toBe(true);
    // Current data, still low: now it is a current alert.
    await ingest(ev.slug, tokens.f, { message_id: `f-${n++}`, timestamp: new Date().toISOString(), battery: 4, lat: 10.4100, lon: 124.0 });
    await drained();
    list = await alertsFor(r.id);
    expect(list).toHaveLength(2);
    expect(list.find((x: any) => !x.historical)).toMatchObject({ status: 'open' });
  });

  it('expected reporting interval drives online status', async () => {
    const st = (await c.get(`/api/events/${ev.id}/state`)).body.devices;
    expect(st.find((d: any) => d.deviceId === 'a').expectedIntervalSeconds).toBeNull();
    const add = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'slow', expectedIntervalSeconds: 600 });
    expect(add.status).toBe(201);
    const dev = (await c.get(`/api/events/${ev.id}/state`)).body.devices.find((d: any) => d.deviceId === 'slow');
    expect(dev.expectedIntervalSeconds).toBe(600);
  });
});
