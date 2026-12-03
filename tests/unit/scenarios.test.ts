import { describe, expect, it } from 'vitest';
import { corrupt, messageAt, planAt, positionAt, type ScenarioConfig } from '../../services/simulator/src/scenarios.ts';

const base: ScenarioConfig = {
  kind: 'waypoints', seed: 7, deviceCount: 3, intervalSeconds: 5, center: { lat: 10.3, lon: 123.9 }, radiusMeters: 300,
  fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'battery', type: 'number' }, { name: 'temp', type: 'number', min: -10, max: 40 }, { name: 'mode', type: 'string', enum: ['A', 'B'] }, { name: 'ok', type: 'boolean' }],
  mapping: { latitude: 'lat', longitude: 'lon', battery: 'battery' },
};
const metres = (a: any, b: any) => Math.hypot((a.lat - b.lat) * 111_320, (a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180));

describe('simulator scenarios (S23)', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = messageAt(base, 'sim-x-1', 0, 42, 0, 'run');
    expect(messageAt(base, 'sim-x-1', 0, 42, 0, 'run')).toEqual(a);
    expect(messageAt({ ...base, seed: 8 }, 'sim-x-1', 0, 42, 0, 'run')).not.toEqual(messageAt({ ...base, kind: 'random_walk' }, 'sim-x-1', 0, 42, 0, 'run'));
    expect(a.message_id).toBe('sim-x-1-run-42');
  });
  it('fills schema fields within their bounds and maps semantics', () => {
    for (let s = 0; s < 200; s++) {
      const m = messageAt(base, 'd', 1, s, s * 5000, 'r');
      expect(m.temp as number).toBeGreaterThanOrEqual(-10);
      expect(m.temp as number).toBeLessThanOrEqual(40);
      expect(['A', 'B']).toContain(m.mode);
      expect(typeof m.ok).toBe('boolean');
      expect(m.battery as number).toBeLessThanOrEqual(100);
    }
    // 10 %/h drain: after 1 h (720 steps of 5 s) device 0 is at 90 %.
    expect(messageAt(base, 'd', 0, 720, 0, 'r').battery).toBe(90);
  });
  it('movement: stationary stays put, waypoints move at the configured speed, formation keeps ~20 m spacing', () => {
    const st = { ...base, kind: 'stationary' as const };
    expect(positionAt(st, 2, 0)).toEqual(positionAt(st, 2, 500));
    const wp = { ...base, speedMps: 4 };
    expect(metres(positionAt(wp, 0, 10), positionAt(wp, 0, 11))).toBeCloseTo(20, 0); // 4 m/s × 5 s
    const f = { ...base, kind: 'formation' as const };
    expect(metres(positionAt(f, 0, 30), positionAt(f, 1, 30))).toBeGreaterThan(25);
    expect(metres(positionAt(f, 0, 30), positionAt(f, 1, 30))).toBeLessThan(32); // √(20²+20²) ≈ 28 m
    const rw = { ...base, kind: 'random_walk' as const };
    for (let s = 0; s < 500; s += 50) expect(metres(positionAt(rw, 0, s), base.center)).toBeLessThanOrEqual(300 * 0.9 + 1);
  });
  it('dropout windows take roughly the configured share of time; duplicates and invalid messages are injected', () => {
    const cfg = { ...base, dropoutRate: 0.3, duplicateRate: 0.1, invalidRate: 0.1 };
    let off = 0, dup = 0, inv = 0;
    for (let s = 0; s < 4000; s++) { const p = planAt(cfg, 0, s); off += +!p.online; dup += +p.duplicate; inv += +p.invalid; }
    expect(off / 4000).toBeGreaterThan(0.12);
    expect(off / 4000).toBeLessThan(0.45);
    expect(dup / 4000).toBeGreaterThan(0.07);
    expect(inv / 4000).toBeLessThan(0.13);
    const bad = corrupt(messageAt(cfg, 'd', 0, 3, 0, 'r'), cfg, 0, 3);
    expect(Object.values(bad).includes('not-a-number') || bad.timestamp === undefined).toBe(true);
  });
});
