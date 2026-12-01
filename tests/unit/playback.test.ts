import { describe, expect, it } from 'vitest';
import { gapThresholdMs, lastIndexAtOrBefore, positionAt, trailUntil, type Point } from '../../apps/web/src/playback.ts';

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
});
