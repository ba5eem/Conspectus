import { describe, expect, it } from 'vitest';
import { minIntervalFor, refuseDenseInBatch, spacingToleranceSeconds, tierOf, tiers } from '#shared/tiers.ts';

describe('limit tiers (S27 follow-up, ADR 0034; ADR 0042)', () => {
  it('free and demo default to 10 s, internal to none; there are no paid tiers', () => {
    const t = tiers({});
    expect(t.free.minReportIntervalSeconds).toBe(10);
    expect(t.demo.minReportIntervalSeconds).toBe(10);
    expect(t.internal.minReportIntervalSeconds).toBe(0);
    expect(Object.keys(t).sort()).toEqual(['demo', 'free', 'internal']);
  });
  it('is configurable, and unknown tiers fall back to the standard limits', () => {
    expect(minIntervalFor('free', { FREE_MIN_REPORT_INTERVAL_S: '30' })).toBe(30);
    expect(minIntervalFor('professional', {})).toBe(10); // a retired name falls back
    expect(tierOf('nonsense', {}).id).toBe('free');
    expect(spacingToleranceSeconds(10)).toBe(9);
  });
  it('keeps readings at least the spacing apart within a batch, earliest first, ignoring arrival order', () => {
    const at = (s: number) => s * 1000;
    const items = [5, 0, 1, 9, 18, 20, 30].map((s, idx) => ({ idx, t: at(s), id: `m${idx}` }));
    // sorted: 0 (idx1) keep, 1 refuse, 5 refuse, 9 keep, 18 keep, 20 refuse, 30 keep
    expect([...refuseDenseInBatch(items, 9000)].sort()).toEqual([0, 2, 5]);
    expect(refuseDenseInBatch(items, 0).size).toBe(0);
    // the same message id twice is left to duplicate handling
    expect(refuseDenseInBatch([{ idx: 0, t: 0, id: 'a' }, { idx: 1, t: 1000, id: 'a' }], 9000).size).toBe(0);
  });
});
