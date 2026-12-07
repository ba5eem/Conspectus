import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LatestFetcher } from '../../apps/web/src/playback.ts';

/** Comparison-table refresh during playback (#66): bounded rate, latest time, no stale overwrite. */
describe('LatestFetcher', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Simulates playback at `speed`× for `seconds` of wall time at 60 fps, with responses delayed by `delayMs`. */
  async function play(speed: number, seconds: number, delayMs: number) {
    const requests: number[] = [];
    const applied: number[] = [];
    const f = new LatestFetcher<number, number>((t) => { requests.push(t); return new Promise((r) => setTimeout(() => r(t), delayMs)); }, (v) => applied.push(v), () => Date.now());
    let t = 0;
    for (let frame = 0; frame < seconds * 60; frame++) {
      t += (1000 / 60) * speed;
      f.want(t, 'ev|false|', 700);
      await vi.advanceTimersByTimeAsync(1000 / 60);
    }
    await vi.advanceTimersByTimeAsync(delayMs + 800);
    return { requests, applied, finalT: t };
  }

  it.each([60, 1800])('at %i× it refreshes about every 700 ms, never freezes, and ends on the latest time', async (speed) => {
    const { requests, applied, finalT } = await play(speed, 10, 400);
    expect(requests.length).toBeGreaterThanOrEqual(13); // a trailing debounce would make ~0 here
    expect(requests.length).toBeLessThanOrEqual(16);    // bounded: ≤ 1 per 700 ms (+ the first)
    expect(applied.length).toBe(requests.length);
    expect(applied.at(-1)).toBeCloseTo(finalT, 6);
    for (let i = 1; i < applied.length; i++) expect(applied[i]).toBeGreaterThan(applied[i - 1]); // never goes back
  });

  it('a slow older response never overwrites a newer one', async () => {
    const delays = [1500, 10];
    const applied: number[] = [];
    const f = new LatestFetcher<number, number>((t) => new Promise((r) => setTimeout(() => r(t), delays.shift() ?? 10)), (v) => applied.push(v), () => Date.now());
    f.want(1, 'c', 100);
    await vi.advanceTimersByTimeAsync(150);
    f.want(2, 'c', 100);
    await vi.advanceTimersByTimeAsync(2000);
    expect(applied).toEqual([2]);
  });

  it('a scrub (reset) or a filter change voids answers still in flight', async () => {
    const applied: number[] = [];
    const f = new LatestFetcher<number, number>((t) => new Promise((r) => setTimeout(() => r(t), 500)), (v) => applied.push(v), () => Date.now());
    f.want(100, 'a', 700);
    await vi.advanceTimersByTimeAsync(10);
    f.reset();
    f.want(5, 'a', 150);
    await vi.advanceTimersByTimeAsync(1000);
    expect(applied).toEqual([5]);
    f.want(200, 'a', 150);
    await vi.advanceTimersByTimeAsync(10);
    f.want(7, 'b', 150); // device filter changed: the 'a' answer is void
    await vi.advanceTimersByTimeAsync(1000);
    expect(applied).toEqual([5, 7]);
  });

  it('nothing is applied after dispose (event navigation)', async () => {
    const applied: number[] = [];
    const f = new LatestFetcher<number, number>((t) => new Promise((r) => setTimeout(() => r(t), 100)), (v) => applied.push(v), () => Date.now());
    f.want(1, 'a', 700);
    f.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(applied).toEqual([]);
  });
});
