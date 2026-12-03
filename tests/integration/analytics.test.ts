import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { client, destroyAll, ingest, login, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/**
 * Research analytics (ADR 0013). Uses preflight-window data (timestamps in the past) so every
 * expected number can be derived by hand below.
 */
describe('research analytics', () => {
  let c: Client;
  let ev: any;
  const tok: Record<string, string> = {};
  let t0: number;
  const STEP = 5_000;
  const SLOTS = 30;
  const SKIP = new Set([10, 11, 12, 13, 14, 15, 16, 17]); // one 45 s gap → 8 missing slots
  const at = (ms: number) => new Date(ms).toISOString();
  const lonAt = (i: number) => 123.9 + i * 0.0001;

  async function run(params: object): Promise<any> {
    const r = await c.post(`/api/events/${ev.id}/analytics/runs`, params);
    expect([200, 202]).toContain(r.status);
    const id = r.body.run.id;
    const done = await waitFor(async () => {
      const x = (await c.get(`/api/events/${ev.id}/analytics/runs/${id}`)).body.run;
      return x.status === 'done' || x.status === 'failed' ? x : null;
    }, 30_000, 200, 'analytics run');
    expect(done.error).toBeNull();
    expect(done.status).toBe('done');
    return done.result;
  }

  beforeAll(async () => {
    c = client(await login('analytics@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'analytics', slug: uniq('anl'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, {
      fields: [
        { name: 'lat', type: 'number' }, { name: 'lon', type: 'number' },
        { name: 'temp', type: 'number', unit: '°C' }, { name: 'bat', type: 'number', unit: '%' }, { name: 'note', type: 'string' },
      ],
      mapping: { latitude: 'lat', longitude: 'lon', battery: 'bat' },
    });
    for (const d of ['a1', 'a2', 'a3']) tok[d] = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
    // Geofence covering slots 0..15 of a1's path; threshold rule on temp.
    await c.post(`/api/events/${ev.id}/geofences`, { name: 'Zone A', coordinates: [[123.89995, 10.29], [123.90155, 10.29], [123.90155, 10.31], [123.89995, 10.31]] });
    await c.post(`/api/events/${ev.id}/rules`, { name: 'hot', field: 'temp', op: '>', threshold: 90 });

    t0 = new Date(ev.startsAt).getTime() - 400_000; // preflight (test) data, all in the past
    const a1 = [];
    for (let i = 0; i < SLOTS; i++) {
      if (SKIP.has(i)) continue;
      a1.push({ message_id: `a1-${i}`, timestamp: at(t0 + i * STEP), lat: 10.3, lon: lonAt(i), temp: i === 20 ? 95 : 20 + (i % 3), bat: 100 - i * 0.5, note: 'x' });
    }
    expect((await ingest(ev.slug, tok.a1, { messages: a1 })).body.accepted).toBe(22);
    const gaps = [0, 1, 21, 24, 64, 66, 106];
    const a2 = gaps.map((s, i) => ({ message_id: `a2-${i}`, timestamp: at(t0 + s * 1000), temp: 15 }));
    expect((await ingest(ev.slug, tok.a2, { messages: a2 })).body.accepted).toBe(7);
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 15_000, 200, 'processing');
  });
  afterAll(async () => { await destroyAll(c); });

  it('reporting, availability, loss estimates and delays per device', async () => {
    const r = await run({ includeTest: true });
    expect(r.overview).toMatchObject({ messages: 29, devices: 3, devicesWithData: 2, positions: 22, alerts: 3 });
    const a1 = r.devices.find((d: any) => d.deviceId === 'a1');
    expect(a1).toMatchObject({ messages: 22, positions: 22, first: at(t0), last: at(t0 + 29 * STEP) });
    expect(a1.interval.median).toBe(5);
    expect(a1.gaps).toMatchObject({ thresholdSeconds: 30, count: 1, totalSeconds: 45, longestSeconds: 45 });
    expect(a1.estimatedMissing).toBe(8);
    expect(a1.lossNote).toBeNull();
    // Availability = (window − 45 s gap − leading silence − trailing silence) / window.
    const W = r.window.seconds;
    const lead = (t0 - new Date(r.window.start).getTime()) / 1000;
    const trail = (new Date(r.window.end).getTime() - (t0 + 29 * STEP)) / 1000;
    expect(a1.availability).toBeCloseTo((W - 45 - lead - trail) / W, 3);

    const a2 = r.devices.find((d: any) => d.deviceId === 'a2');
    expect(a2.estimatedMissing).toBeNull();
    expect(a2.lossNote).toMatch(/irregular/);
    expect(a2.positions).toBe(0);
    expect(a2.distanceMeters).toBeNull();

    const a3 = r.devices.find((d: any) => d.deviceId === 'a3');
    expect(a3).toMatchObject({ messages: 0, availability: 0, first: null, estimatedMissing: null });
    expect(r.methods.join(' ')).toMatch(/Availability/);
  });

  it('movement, battery, field statistics, distributions, trends and outliers', async () => {
    const r = (await c.get(`/api/events/${ev.id}/analytics`)).body.latest.result;
    const a1 = r.devices.find((d: any) => d.deviceId === 'a1');
    // 29 steps of 0.0001° longitude at 10.3° N ≈ 10.95 m each.
    expect(a1.distanceMeters).toBeGreaterThan(310);
    expect(a1.distanceMeters).toBeLessThan(325);
    expect(a1.derivedSpeed.median).toBeCloseTo(10.95 / 5, 1);
    expect(a1.battery.first).toBe(100);
    expect(a1.battery.last).toBe(100 - 29 * 0.5);
    expect(a1.battery.ratePerHour).toBeCloseTo(-360, 3); // −0.5 % per 5 s
    expect(r.methods.join(' ')).toMatch(/no speed field is mapped/);

    expect(Object.keys(r.fields).sort()).toEqual(['bat', 'temp']); // lat/lon and the string field are excluded
    expect(r.schema.numericFields.map((f: any) => f.name)).toEqual(['temp', 'bat']); // schema order, for display
    const temp = r.fields.temp;
    expect(temp.overall).toMatchObject({ n: 29, min: 15, max: 95 });
    expect(temp.histogram).toHaveLength(20);
    expect(temp.histogram.reduce((s: number, b: any) => s + b.count, 0)).toBe(29);
    expect(temp.trend.reduce((s: number, b: any) => s + b.n, 0)).toBe(29);
    expect(a1.fields.temp).toMatchObject({ n: 22, max: 95 });
    expect(r.devices.find((d: any) => d.deviceId === 'a2').fields.temp).toMatchObject({ n: 7, mean: 15, stddev: 0 });
    expect(r.outliers).toEqual([expect.objectContaining({ deviceId: 'a1', field: 'temp', messageId: 'a1-20', value: 95 })]);
    expect(r.outliers[0].score).toBeGreaterThan(3);
    expect(a1.outliers).toBe(1);
  });

  it('geofence time inside, alert breakdowns and spatial coverage', async () => {
    const r = (await c.get(`/api/events/${ev.id}/analytics`)).body.latest.result;
    const zone = r.geofences.find((g: any) => g.name === 'Zone A');
    expect(zone).toMatchObject({ enters: 1, exits: 1 });
    // Slots 0..9 inside: 9 × 5 s, then slot 9 → 18 is a 45 s gap capped at the 30 s threshold.
    expect(zone.timeInside).toEqual([{ deviceId: 'a1', seconds: 75 }]);
    expect(r.alerts).toMatchObject({ total: 3, byKind: { geofence_enter: 1, geofence_exit: 1, threshold: 1 } });
    expect(r.alerts.bySource).toEqual(expect.arrayContaining([{ source: 'hot', count: 1 }, { source: 'Zone A', count: 2 }]));
    expect(r.alerts.timeline.reduce((s: number, b: any) => s + b.count, 0)).toBe(3);
    expect(r.spatial.bbox).toEqual([lonAt(0), 10.3, lonAt(29), 10.3]);
    expect(r.spatial.hullAreaKm2).toBeCloseTo(0, 6); // collinear track: no area
    expect(r.spatial.cells.reduce((s: number, x: any) => s + x[2], 0)).toBe(22);
  });

  it('IQR outlier method, default run excludes preflight data, one active run at a time', async () => {
    const iqr = await run({ includeTest: true, outlierMethod: 'iqr', outlierThreshold: 1.5 });
    expect(iqr.params).toMatchObject({ outlierMethod: 'iqr', outlierThreshold: 1.5 });
    expect(iqr.outliers.some((o: any) => o.messageId === 'a1-20')).toBe(true);
    expect(iqr.methods.join(' ')).toMatch(/IQR/);

    const first = await c.post(`/api/events/${ev.id}/analytics/runs`, {});
    const second = await c.post(`/api/events/${ev.id}/analytics/runs`, { includeTest: true });
    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(second.body.run.id).toBe(first.body.run.id);
    const def = await waitFor(async () => {
      const x = (await c.get(`/api/events/${ev.id}/analytics/runs/${first.body.run.id}`)).body.run;
      return x.status === 'done' ? x.result : null;
    }, 30_000, 200, 'default run');
    expect(def.overview.messages).toBe(0); // everything above was preflight test data
    expect(def.limitations.join(' ')).toMatch(/Preflight test data is excluded/);
    expect(def.devices.every((d: any) => d.availability === 0)).toBe(true);

    const dl = await c.raw(`/api/events/${ev.id}/analytics.json`);
    expect(dl.headers.get('content-disposition')).toMatch(/analytics\.json/);
    expect(((await dl.json()) as any).version).toBe(1);
  });

  it('owner-only, validated parameters', async () => {
    const other = client(await login('analytics-other@example.test'));
    expect((await other.get(`/api/events/${ev.id}/analytics`)).status).toBe(404);
    expect((await other.post(`/api/events/${ev.id}/analytics/runs`, {})).status).toBe(404);
    expect((await c.post(`/api/events/${ev.id}/analytics/runs`, { outlierMethod: 'ai' })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/analytics/runs`, { outlierThreshold: 100 })).status).toBe(400);
    expect((await c.get(`/api/events/${ev.id}/analytics/runs/999999`)).status).toBe(404);
  });
});
