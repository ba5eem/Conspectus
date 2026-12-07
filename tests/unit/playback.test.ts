import { describe, expect, it } from 'vitest';
import { gapThresholdMs, lastIndexAtOrBefore, lonDelta, positionAt, trailUntil, wrapLon, type Point } from '../../apps/web/src/playback.ts';

/** Client-side playback position rules (ADR 0012): measured vs interpolated vs last known vs stale. */
const pts: Point[] = [[0, 10, 120], [10_000, 11, 121], [20_000, 12, 122], [200_000, 20, 130]];

describe('playback helpers', () => {
  it('gap threshold is 3× the typical interval, at least 30 s', () => {
    expect(gapThresholdMs(10)).toBe(30_000);
    expect(gapThresholdMs(60)).toBe(180_000);
    expect(gapThresholdMs(null)).toBe(30_000);
  });

  it('binary-searches the last point at or before t', () => {
    expect(lastIndexAtOrBefore(pts, -1)).toBe(-1);
    expect(lastIndexAtOrBefore(pts, 0)).toBe(0);
    expect(lastIndexAtOrBefore(pts, 15_000)).toBe(1);
    expect(lastIndexAtOrBefore(pts, 999_999)).toBe(3);
  });

  it('labels measured, interpolated, last-known and stale positions', () => {
    const gap = 30_000;
    expect(positionAt(pts, -5, gap)).toBeNull();
    expect(positionAt(pts, 10_500, gap)).toMatchObject({ lat: 11, lon: 121, status: 'measured' });
    expect(positionAt(pts, 15_000, gap)).toMatchObject({ lat: 11.5, lon: 121.5, status: 'interpolated', basedOn: 10_000, ageSeconds: 5 });
    // 20 s → 200 s is a gap: no interpolation across it.
    expect(positionAt(pts, 40_000, gap)).toMatchObject({ lat: 12, lon: 122, status: 'last-known', ageSeconds: 20 });
    expect(positionAt(pts, 100_000, gap)).toMatchObject({ lat: 12, lon: 122, status: 'stale', ageSeconds: 80 });
    expect(positionAt(pts, 300_000, gap)).toMatchObject({ lat: 20, status: 'stale' });
  });

  it('trail ends at the current (interpolated) position and can be windowed', () => {
    const cur = positionAt(pts, 15_000, 30_000);
    expect(trailUntil(pts, 15_000, cur)).toEqual([[120, 10], [121, 11], [121.5, 11.5]]);
    expect(trailUntil(pts, 25_000, positionAt(pts, 25_000, 30_000), 10_000)).toEqual([[122, 12]]);
    expect(trailUntil(pts, -1, null)).toEqual([]);
  });

  it('interpolates across the antimeridian the short way, in both directions (#63)', () => {
    const east: Point[] = [[0, 0, 179], [10_000, 0, -179]];
    const mid = positionAt(east, 5_000, 30_000)!;
    expect(mid.status).toBe('interpolated');
    expect(Math.abs(mid.lon)).toBeCloseTo(180, 9);
    expect(positionAt(east, 2_500, 30_000)!.lon).toBeCloseTo(179.5, 9);
    expect(positionAt(east, 7_500, 30_000)!.lon).toBeCloseTo(-179.5, 9);
    const west: Point[] = [[0, 0, -179], [10_000, 0, 179]];
    expect(positionAt(west, 2_500, 30_000)!.lon).toBeCloseTo(-179.5, 9);
    expect(positionAt(west, 7_500, 30_000)!.lon).toBeCloseTo(179.5, 9);
    // endpoints are the measured points, unchanged
    expect(positionAt(east, 0, 30_000)!.lon).toBe(179);
    expect(positionAt(east, 10_000, 30_000)!.lon).toBe(-179);
  });

  it('unwraps trails so a crossing is a short segment; ordinary tracks are unchanged (#63)', () => {
    const east: Point[] = [[0, 0, 178], [10_000, 1, 179], [20_000, 2, -179], [30_000, 3, -178]];
    expect(trailUntil(east, 30_000, null)).toEqual([[178, 0], [179, 1], [181, 2], [182, 3]]);
    const cur = positionAt(east, 15_000, 30_000);
    const t = trailUntil(east, 15_000, cur);
    expect(t[t.length - 1][0]).toBeCloseTo(180, 9);
    const west: Point[] = [[0, 0, -179], [10_000, 0, 179]];
    expect(trailUntil(west, 10_000, null)).toEqual([[-179, 0], [-181, 0]]);
    expect(trailUntil(pts, 30_000, null).every(([lon]) => lon >= 120 && lon <= 123)).toBe(true);
  });

  it('wraps and measures longitude deltas', () => {
    expect(wrapLon(181)).toBe(-179);
    expect(wrapLon(-181)).toBe(179);
    expect(wrapLon(180)).toBe(180);
    expect(wrapLon(10)).toBe(10);
    expect(lonDelta(179, -179)).toBe(2);
    expect(lonDelta(-179, 179)).toBe(-2);
    expect(lonDelta(10, 20)).toBe(10);
  });
});
