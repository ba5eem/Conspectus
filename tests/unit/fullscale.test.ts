import { describe, expect, it } from 'vitest';
import { convexHull } from '../../services/event-worker/src/analytics.ts';
import { trackPlot, PRINT_THEME } from '#shared/charts.ts';
import { trackPointsPerDevice } from '../../services/event-worker/src/report.ts';

describe('full free-tier scale helpers (S27 follow-up, ADR 0035)', () => {
  it('convex hull: square with interior and collinear points keeps only the corners', () => {
    const pts: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0], [0.5, 1.5]];
    expect(convexHull(pts).map((p) => p.join(',')).sort()).toEqual(['0,0', '0,2', '2,0', '2,2']);
  });
  it('convex hull merged batch by batch equals the hull of all points', () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const all: [number, number][] = Array.from({ length: 20_000 }, () => [123.9 + rnd() * 0.01, 10.3 + rnd() * 0.01]);
    let h: [number, number][] = [];
    for (let k = 0; k < all.length; k += 1000) h = convexHull(h.concat(all.slice(k, k + 1000)));
    const norm = (x: [number, number][]) => x.map((p) => p.join(',')).sort();
    expect(norm(h)).toEqual(norm(convexHull(all)));
  });
  it('track plot handles 200k points (no argument spreading) and the figure budget caps points per device', () => {
    const tracks = Array.from({ length: 100 }, (_, i) => ({ deviceId: `d${i}`, points: Array.from({ length: 2000 }, (_, j) => [10.3 + j * 1e-6, 123.9 + i * 1e-4] as [number, number]) }));
    expect(() => trackPlot({ theme: PRINT_THEME, label: 'Movement', tracks, fences: [] })).not.toThrow();
    expect(trackPointsPerDevice(100)).toBe(200);
    expect(trackPointsPerDevice(5)).toBe(1500);
    expect(trackPointsPerDevice(10_000)).toBe(50);
  });
});
