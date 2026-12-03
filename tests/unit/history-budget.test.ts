import { describe, expect, it } from 'vitest';
import { trackPointBudget } from '../../apps/api/src/routes/history.ts';

describe('history track point budget (S27)', () => {
  it('keeps the requested size when the total fits', () => {
    expect(trackPointBudget(3000, 10)).toBe(3000);
    expect(trackPointBudget(2000, 1)).toBe(2000);
  });
  it('shrinks the per-device size so 100 devices stay within 60,000 points (first/last included)', () => {
    const per = trackPointBudget(3000, 100);
    expect(per).toBe(598);
    expect((per + 2) * 100).toBeLessThanOrEqual(60_000);
  });
  it('never goes below 10 points per device', () => {
    expect(trackPointBudget(3000, 100_000)).toBe(10);
    expect(trackPointBudget(3000, 0)).toBe(3000);
  });
});
