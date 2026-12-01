import { describe, expect, it } from 'vitest';
import { fmtNum, hbars, histogram, lineChart, niceTicks } from '#shared/charts.ts';

describe('SVG charts (shared by web and PDF)', () => {
  it('nice ticks cover the range', () => {
    expect(niceTicks(0, 97)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(5, 5).length).toBeGreaterThan(1);
  });
  it('formats numbers compactly', () => {
    expect(fmtNum(1234.567)).toBe('1,235');
    expect(fmtNum(3.14159)).toBe('3.14');
    expect(fmtNum(null)).toBe('—');
  });
  it('renders escaped, labelled SVG with per-mark tooltips', () => {
    const line = lineChart({ label: 'temp <trend>', unit: '°C', points: [{ t: 0, v: 1 }, { t: 1000, v: 2 }] });
    expect(line).toMatch(/^<svg[^>]+role="img" aria-label="temp &lt;trend&gt;"/);
    expect(line).toContain('<title>');
    expect(lineChart({ label: 'x', points: [{ t: 0, v: 0 }], emptyText: 'No alerts' })).toContain('No alerts');
    const h = histogram({ label: 'h', bins: [{ from: 0, to: 1, count: 2 }, { from: 1, to: 2, count: 0 }] });
    expect((h.match(/<rect/g) ?? []).length).toBe(1); // empty bins draw nothing
    expect(hbars({ label: 'b', items: [{ label: '<script>', value: 1 }] })).not.toContain('<script>');
  });
});
