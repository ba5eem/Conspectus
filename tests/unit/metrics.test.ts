import { describe, expect, it } from 'vitest';
import { Registry } from '#shared/metrics.ts';

/** Prometheus text exposition (ADR 0025). */
describe('metrics registry', () => {
  it('renders counters, gauges and histograms in the text format', async () => {
    const r = new Registry();
    const c = r.counter('x_total', 'Things.\nDone', ['kind']);
    c.inc({ kind: 'a' });
    c.inc({ kind: 'a' }, 2);
    c.inc({ kind: 'q"\\' });
    r.counter('y_total', 'Unlabelled, never incremented.');
    r.gauge('g', 'Gauge.', [], (g) => g.set({}, 7));
    const h = r.histogram('h_seconds', 'Hist.', ['route'], [0.1, 1]);
    h.observe({ route: '/a/:id' }, 0.05);
    h.observe({ route: '/a/:id' }, 0.5);
    h.observe({ route: '/a/:id' }, 5);
    const text = await r.render();
    expect(text).toContain('# HELP x_total Things.\\nDone\n# TYPE x_total counter\n');
    expect(text).toContain('x_total{kind="a"} 3\n');
    expect(text).toContain('x_total{kind="q\\"\\\\"} 1\n');
    expect(text).toContain('y_total 0\n');
    expect(text).toContain('# TYPE g gauge\ng 7\n');
    expect(text).toContain('h_seconds_bucket{route="/a/:id",le="0.1"} 1\n');
    expect(text).toContain('h_seconds_bucket{route="/a/:id",le="1"} 2\n');
    expect(text).toContain('h_seconds_bucket{route="/a/:id",le="+Inf"} 3\n');
    expect(text).toContain('h_seconds_sum{route="/a/:id"} 5.55\n');
    expect(text).toContain('h_seconds_count{route="/a/:id"} 3\n');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('rejects bad names, unknown labels, duplicates and decreasing counters', () => {
    const r = new Registry();
    expect(() => r.counter('bad-name', 'x')).toThrow();
    expect(() => r.histogram('h', 'x', ['le'], [1])).toThrow();
    const c = r.counter('ok_total', 'x', ['a']);
    expect(() => c.inc({ b: '1' })).toThrow();
    expect(() => c.inc({ a: '1' }, -1)).toThrow();
    expect(() => r.counter('ok_total', 'again')).toThrow();
  });

  it('a failing gauge collector empties that gauge without breaking the scrape', async () => {
    const r = new Registry();
    r.gauge('good', 'x', [], (g) => g.set({}, 1));
    r.gauge('bad', 'x', [], () => { throw new Error('db down'); });
    const text = await r.render();
    expect(text).toContain('good 1\n');
    expect(text).toMatch(/# TYPE bad gauge\n(?!bad )/);
  });
});

describe('metrics series initialisation', () => {
  it('unlabelled histograms and init() counters render zero series before any observation', async () => {
    const r = new Registry();
    r.histogram('d_seconds', 'x', [], [1]);
    r.counter('ops_total', 'x', ['op']).init({ op: 'a' }, { op: 'b' });
    const text = await r.render();
    expect(text).toContain('d_seconds_bucket{le="+Inf"} 0\n');
    expect(text).toContain('d_seconds_count 0\n');
    expect(text).toContain('ops_total{op="a"} 0\nops_total{op="b"} 0\n');
  });
});
