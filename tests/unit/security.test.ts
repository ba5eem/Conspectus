import { describe, expect, it } from 'vitest';
import { hbars, histogram, lineChart } from '#shared/charts.ts';

/** S28 (docs/THREAT-MODEL.md §4.2): SVG charts are inserted as HTML, so every user-supplied string must be escaped. */
describe('chart text escaping', () => {
  const evil = '"><script>alert(1)</script><x a=\'';
  it('escapes labels, units and item names', () => {
    const svgs = [
      lineChart({ label: evil, unit: evil, points: [{ t: 0, v: 1 }, { t: 1000, v: 2 }] }),
      lineChart({ label: evil, points: [], emptyText: evil }),
      histogram({ label: evil, unit: evil, bins: [{ from: 0, to: 1, count: 3 }] }),
      hbars({ label: evil, items: [{ label: evil, value: 1, display: evil }] }),
    ];
    for (const s of svgs) {
      expect(s).not.toContain('<script');
      expect(s).not.toMatch(/="[^"]*"><script/);
      expect(s).toContain('&lt;script&gt;');
    }
  });
});

describe('payload nesting guard (S28)', async () => {
  const { nestedDeeperThan, MAX_PAYLOAD_DEPTH } = await import('../../apps/api/src/ingest-core.ts');
  it('measures depth without recursion and allows normal payloads', () => {
    expect(nestedDeeperThan({ a: 1, b: { c: [1, 2, { d: 3 }] } }, MAX_PAYLOAD_DEPTH)).toBe(false);
    expect(nestedDeeperThan('[[[', 1)).toBe(false);
    expect(nestedDeeperThan({ a: { b: 1 } }, 1)).toBe(true);
    let deep: any = 1;
    for (let i = 0; i < 200_000; i++) deep = [deep];
    expect(nestedDeeperThan(deep, MAX_PAYLOAD_DEPTH)).toBe(true);
  });
});
