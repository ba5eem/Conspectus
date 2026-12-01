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

import { trackPlot } from '#shared/charts.ts';
import { pdfText } from '../../services/event-worker/src/report.ts';

describe('report helpers', () => {
  it('maps text onto the standard PDF font character set', () => {
    expect(pdfText('|z| ≥ 3 − ok → 5 km² · 20 °C – “x” …')).toBe('|z| >= 3 - ok -> 5 km² · 20 °C – “x” …');
    expect(pdfText('漢')).toBe('?');
  });
  it('track plot has a legend, start/end markers, scale bar and groups extra devices as Other', () => {
    const tracks = Array.from({ length: 10 }, (_, i) => ({ deviceId: `d${i}`, points: [[10, 120 + i * 0.001], [10.001, 120.001 + i * 0.001]] as [number, number][] }));
    const svg = trackPlot({ label: 'map', tracks, fences: [{ name: 'Zone', ring: [[120, 10], [120.01, 10], [120.01, 10.01], [120, 10]] }] });
    expect(svg).toContain('Other (2)');
    expect((svg.match(/<circle/g) ?? []).length).toBe(20);
    expect(svg).toMatch(/>\d+ (m|km)</);
    expect(svg).toContain('Zone');
    expect(trackPlot({ label: 'empty', tracks: [] })).toContain('No positions');
  });
});
