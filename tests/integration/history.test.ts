import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { client, destroyAll, dockerExec, ingest, login, resourceNamesFor, uniq, waitFor, waitForState, type Client, useInternalTier } from '../helpers.ts';

/** Historical playback (ADR 0012): summary, tracks with sampling, state at t, alerts, annotations, backfill. */
describe('historical playback API', () => {
  let c: Client;
  let ev: any;
  const tok: Record<string, string> = {};
  let t0: number; // first real (non-test) measurement time
  const STEP = 8_000;
  const at = (ms: number) => new Date(ms).toISOString();
  const pos = (i: number) => ({ lat: 10.3 + i * 0.001, lon: 123.9 + i * 0.001 });

  beforeAll(async () => {
    c = client(await login('history@example.test'));
    await destroyAll(c);
    const r = await c.post('/api/events', { name: 'history', slug: uniq('hist'), startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
    await useInternalTier(ev.id); // dense test data (ADR 0034)
    await c.put(`/api/events/${ev.id}/schema`, {
      fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temp', type: 'number' }],
      mapping: { latitude: 'lat', longitude: 'lon' },
    });
    for (const d of ['h1', 'h2', 'h3']) tok[d] = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
    await c.post(`/api/events/${ev.id}/rules`, { name: 'hot', field: 'temp', op: '>', threshold: 50 });

    t0 = new Date(ev.startsAt).getTime() + 1000;
    // h1: 25 positions 8 s apart, sent out of order (reverse), one hot reading at i = 12.
    const h1 = Array.from({ length: 25 }, (_, i) => ({ message_id: `h1-${i}`, timestamp: at(t0 + i * STEP), ...pos(i), temp: i === 12 ? 70 : 20 }));
    expect((await ingest(ev.slug, tok.h1, { messages: [...h1].reverse() })).body.accepted).toBe(25);
    // h2: preflight test data (before the start) plus two real messages, the second without a position.
    const h2 = [
      { message_id: 'h2-test', timestamp: at(t0 - 120_000), lat: 1, lon: 1, temp: 10 },
      { message_id: 'h2-0', timestamp: at(t0 + 4_000), lat: 10.5, lon: 124, temp: 21 },
      { message_id: 'h2-1', timestamp: at(t0 + 60_000), temp: 22 },
    ];
    expect((await ingest(ev.slug, tok.h2, { messages: h2 })).body.accepted).toBe(3);
    await waitFor(async () => (await c.get(`/api/events/${ev.id}/state`)).body.counts.pending === 0, 15_000, 200, 'processing');
  });
  afterAll(async () => { await destroyAll(c); });

  it('summary: coverage per device, typical interval, test data excluded by default', async () => {
    const s = (await c.get(`/api/events/${ev.id}/history/summary`)).body;
    const by = Object.fromEntries(s.devices.map((d: any) => [d.deviceId, d]));
    expect(by.h1).toMatchObject({ messages: 25, positions: 25, first: at(t0), last: at(t0 + 24 * STEP), medianIntervalSeconds: 8 });
    expect(by.h2).toMatchObject({ messages: 2, positions: 1 });
    expect(by.h3).toMatchObject({ messages: 0, first: null, medianIntervalSeconds: null });
    expect(s.range.first).toBe(at(t0));
    const withTest = (await c.get(`/api/events/${ev.id}/history/summary?includeTest=true`)).body;
    expect(withTest.devices.find((d: any) => d.deviceId === 'h2').messages).toBe(3);
    expect(withTest.range.first).toBe(at(t0 - 120_000));
  });

  it('tracks: measured positions in time order (late arrivals included), sampled above maxPoints', async () => {
    const full = (await c.get(`/api/events/${ev.id}/history/tracks`)).body;
    const h1 = full.devices.find((d: any) => d.deviceId === 'h1');
    expect(h1).toMatchObject({ total: 25, returned: 25, sampled: false });
    expect(h1.points.map((p: any) => p[0])).toEqual(Array.from({ length: 25 }, (_, i) => t0 + i * STEP));
    expect(h1.points[3].slice(1)).toEqual([pos(3).lat, pos(3).lon]);
    expect(full.devices.find((d: any) => d.deviceId === 'h2').points).toHaveLength(1); // h2-1 has no position
    expect(full.devices.find((d: any) => d.deviceId === 'h3')).toBeUndefined();

    const sampled = (await c.get(`/api/events/${ev.id}/history/tracks?devices=h1&maxPoints=10`)).body;
    const s1 = sampled.devices[0];
    expect(sampled.sampled).toBe(true);
    expect(s1.sampled).toBe(true);
    expect(s1.returned).toBeLessThanOrEqual(12);
    expect(s1.points[0][0]).toBe(t0); // first and last are always kept
    expect(s1.points.at(-1)[0]).toBe(t0 + 24 * STEP);

    const window = (await c.get(`/api/events/${ev.id}/history/tracks?from=${at(t0 + 5 * STEP)}&to=${at(t0 + 9 * STEP)}&devices=h1`)).body;
    expect(window.devices[0].points.map((p: any) => p[0])).toEqual([5, 6, 7, 8, 9].map((i) => t0 + i * STEP));
  });

  it('state at t: last message at or before t with its full payload, plus the next one', async () => {
    const t = t0 + 10 * STEP + 3000;
    const r = (await c.get(`/api/events/${ev.id}/history/at?t=${at(t)}`)).body;
    const h1 = r.devices.find((d: any) => d.deviceId === 'h1');
    expect(h1.previous).toMatchObject({ messageId: 'h1-10', measuredAt: at(t0 + 10 * STEP), position: pos(10), ageSeconds: 3 });
    expect(h1.previous.values).toMatchObject({ temp: 20, lat: pos(10).lat });
    expect(h1.next).toMatchObject({ measuredAt: at(t0 + 11 * STEP), position: pos(11) });
    const h2 = r.devices.find((d: any) => d.deviceId === 'h2');
    expect(h2.previous).toMatchObject({ messageId: 'h2-1', position: null }); // measured, but no position in that message
    const mid = (await c.get(`/api/events/${ev.id}/history/at?t=${at(t0 + 30_000)}&devices=h2`)).body.devices[0];
    expect(mid.previous).toMatchObject({ messageId: 'h2-0', position: { lat: 10.5, lon: 124 } });
    expect(mid.next).toMatchObject({ measuredAt: at(t0 + 60_000), position: null });
    const before = (await c.get(`/api/events/${ev.id}/history/at?t=${at(t0 - 1000)}&devices=h2`)).body.devices[0];
    expect(before.previous).toBeNull(); // test data excluded by default
    const beforeTest = (await c.get(`/api/events/${ev.id}/history/at?t=${at(t0 - 1000)}&devices=h2&includeTest=true`)).body.devices[0];
    expect(beforeTest.previous).toMatchObject({ messageId: 'h2-test', isTest: true });
  });

  it('alerts by measurement time', async () => {
    const all = (await c.get(`/api/events/${ev.id}/history/alerts`)).body.alerts;
    const hot = all.find((a: any) => a.kind === 'threshold' && a.deviceId === 'h1');
    expect(hot).toMatchObject({ measuredAt: at(t0 + 12 * STEP), value: 70 });
    const none = (await c.get(`/api/events/${ev.id}/history/alerts?from=${at(t0)}&to=${at(t0 + 11 * STEP)}`)).body.alerts;
    expect(none.filter((a: any) => a.deviceId === 'h1')).toEqual([]);
  });

  it('annotations: create, list, delete, validation', async () => {
    const created = await c.post(`/api/events/${ev.id}/annotations`, { at: at(t0 + 12 * STEP), text: 'Sensor h1 overheated near the ridge', deviceId: 'h1' });
    expect(created.status).toBe(201);
    expect(created.body.annotation).toMatchObject({ at: at(t0 + 12 * STEP), deviceId: 'h1', createdBy: 'history@example.test' });
    await c.post(`/api/events/${ev.id}/annotations`, { at: at(t0), text: 'Start of run' });
    const list = (await c.get(`/api/events/${ev.id}/annotations`)).body.annotations;
    expect(list.map((a: any) => a.text)).toEqual(['Start of run', 'Sensor h1 overheated near the ridge']);
    expect((await c.post(`/api/events/${ev.id}/annotations`, { at: 'yesterday', text: 'x' })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/annotations`, { at: at(t0), text: '' })).status).toBe(400);
    expect((await c.post(`/api/events/${ev.id}/annotations`, { at: at(t0), text: 'x', deviceId: 'nope' })).status).toBe(400);
    expect((await c.del(`/api/events/${ev.id}/annotations/${list[0].id}`)).status).toBe(200);
    expect((await c.del(`/api/events/${ev.id}/annotations/${list[0].id}`)).status).toBe(404);
    expect((await c.get(`/api/events/${ev.id}/annotations`)).body.annotations).toHaveLength(1);
  });

  it('owner-only and validated inputs', async () => {
    const other = client(await login('history-other@example.test'));
    for (const p of ['history/summary', 'history/tracks', `history/at?t=${at(t0)}`, 'history/alerts', 'annotations']) {
      expect((await other.get(`/api/events/${ev.id}/${p}`)).status, p).toBe(404);
    }
    expect((await other.post(`/api/events/${ev.id}/annotations`, { at: at(t0), text: 'x' })).status).toBe(404);
    expect((await c.get(`/api/events/${ev.id}/history/at`)).status).toBe(400);
    expect((await c.get(`/api/events/${ev.id}/history/tracks?from=nope`)).status).toBe(400);
    expect((await c.get(`/api/events/${ev.id}/history/tracks?devices=${encodeURIComponent("x'; drop")}`)).status).toBe(400);
    expect((await c.get(`/api/events/${ev.id}/history/tracks?from=${at(t0 + 1000)}&to=${at(t0)}`)).status).toBe(400);
  });

  it('migration backfill derives positions for rows processed before the history columns existed', async () => {
    const names = await resourceNamesFor(ev.id);
    const psql = (sql: string) => dockerExec(names.db, ['psql', '-U', 'event', '-d', 'event', '-tAc', sql]);
    expect((await psql(`UPDATE telemetry_raw SET lat = NULL, lon = NULL WHERE message_id LIKE 'h1-%'`)).exitCode).toBe(0);
    const migration = readFileSync(new URL('../../services/event-worker/migrations/0003_history.sql', import.meta.url), 'utf8');
    const backfill = migration.slice(migration.indexOf('UPDATE telemetry_raw r SET'), migration.indexOf(';', migration.indexOf('UPDATE telemetry_raw r SET')) + 1);
    expect((await psql(backfill)).exitCode).toBe(0);
    const h1 = (await c.get(`/api/events/${ev.id}/history/tracks?devices=h1`)).body.devices[0];
    expect(h1.total).toBe(25);
    expect(h1.points[7].slice(1)).toEqual([pos(7).lat, pos(7).lon]);
  });
});
