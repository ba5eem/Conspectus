import { describe, expect, it } from 'vitest';
import { peakOccupancy } from '#shared/lifecycle.ts';

const h = 3600_000;
const T0 = Date.UTC(2027, 0, 1, 0);
const w = (a: number, b: number) => ({ provisionAt: new Date(T0 + a * h), expiresAt: new Date(T0 + b * h) });
const at = (a: number) => new Date(T0 + a * h);

/** Peak simultaneous occupancy, the admission quantity (#65). */
describe('peakOccupancy', () => {
  it('two disjoint reservations inside the candidate window peak at one, not two (the audit counterexample)', () => {
    expect(peakOccupancy([w(9, 10), w(11, 12)], at(9), at(12))).toBe(1);
  });
  it('true overlap counts both', () => {
    expect(peakOccupancy([w(9, 11), w(10, 12)], at(9), at(12))).toBe(2);
  });
  it('equal boundaries do not overlap (half-open windows)', () => {
    expect(peakOccupancy([w(9, 10), w(10, 11)], at(9), at(11))).toBe(1);
    expect(peakOccupancy([w(9, 10)], at(10), at(11))).toBe(0);
  });
  it('clips to the candidate window: overlap that happens outside it does not count', () => {
    expect(peakOccupancy([w(0, 5), w(4, 10)], at(5), at(10))).toBe(1);
    expect(peakOccupancy([w(0, 5), w(4, 10)], at(0), at(10))).toBe(2);
  });
  it('nested and many windows', () => {
    expect(peakOccupancy([w(0, 10), w(1, 2), w(3, 4), w(3.5, 5)], at(0), at(10))).toBe(3);
    expect(peakOccupancy([], at(0), at(1))).toBe(0);
  });
});
