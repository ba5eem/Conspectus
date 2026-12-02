/**
 * Minimal Prometheus text exposition (format 0.0.4) for the control plane (ADR 0025).
 * Counters, gauges and histograms with fixed label names; values set at scrape time come from
 * `collect` callbacks. Deliberately small: no dependency, no default metrics beyond `processMetrics`.
 *
 * Label values must stay low-cardinality and must never carry research data, tokens, emails or
 * client IPs: route patterns, protocols, results, lifecycle states and component names only.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';

type Labels = Record<string, string>;
type Kind = 'counter' | 'gauge' | 'histogram';

const NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const escapeHelp = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n');
const escapeValue = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const fmt = (n: number) => (Number.isNaN(n) ? 'NaN' : n === Infinity ? '+Inf' : n === -Infinity ? '-Inf' : String(n));

function labelKey(names: readonly string[], labels: Labels): string {
  for (const k of Object.keys(labels)) if (!names.includes(k)) throw new Error(`unknown label ${k}`);
  return names.map((n) => labels[n] ?? '').join('\u0000');
}
function renderLabels(names: readonly string[], key: string, extra?: [string, string]): string {
  const values = key === '' && names.length === 0 ? [] : key.split('\u0000');
  const parts = names.map((n, i) => `${n}="${escapeValue(values[i] ?? '')}"`);
  if (extra) parts.push(`${extra[0]}="${escapeValue(extra[1])}"`);
  return parts.length ? `{${parts.join(',')}}` : '';
}

abstract class Metric {
  readonly name: string;
  readonly help: string;
  readonly kind: Kind;
  readonly labelNames: readonly string[];
  constructor(name: string, help: string, kind: Kind, labelNames: readonly string[]) {
    this.name = name; this.help = help; this.kind = kind; this.labelNames = labelNames;
    if (!NAME_RE.test(name)) throw new Error(`invalid metric name ${name}`);
    for (const l of labelNames) if (!NAME_RE.test(l) || l.startsWith('__') || l === 'le') throw new Error(`invalid label ${l}`);
  }
  abstract lines(): string[];
}

export class Counter extends Metric {
  private values = new Map<string, number>();
  constructor(name: string, help: string, labelNames: readonly string[] = []) { super(name, help, 'counter', labelNames); }
  inc(labels: Labels = {}, by = 1): void {
    if (!(by >= 0)) throw new Error('counters only increase');
    const k = labelKey(this.labelNames, labels);
    this.values.set(k, (this.values.get(k) ?? 0) + by);
  }
  /** Pre-creates labelled series at zero, so rate()/increase() see their first increment. */
  init(...labelSets: Labels[]): this {
    for (const l of labelSets) { const k = labelKey(this.labelNames, l); if (!this.values.has(k)) this.values.set(k, 0); }
    return this;
  }
  get(labels: Labels = {}): number { return this.values.get(labelKey(this.labelNames, labels)) ?? 0; }
  lines(): string[] {
    if (this.values.size === 0 && this.labelNames.length === 0) return [`${this.name} 0`];
    return [...this.values].map(([k, v]) => `${this.name}${renderLabels(this.labelNames, k)} ${fmt(v)}`);
  }
}

export class Gauge extends Metric {
  private values = new Map<string, number>();
  private collectFn?: (g: Gauge) => void | Promise<void>;
  constructor(name: string, help: string, labelNames: readonly string[] = [], collectFn?: (g: Gauge) => void | Promise<void>) {
    super(name, help, 'gauge', labelNames);
    this.collectFn = collectFn;
  }
  set(labels: Labels, value: number): void { this.values.set(labelKey(this.labelNames, labels), value); }
  reset(): void { this.values.clear(); }
  async collect(): Promise<void> { await this.collectFn?.(this); }
  lines(): string[] { return [...this.values].map(([k, v]) => `${this.name}${renderLabels(this.labelNames, k)} ${fmt(v)}`); }
}

export class Histogram extends Metric {
  private series = new Map<string, { counts: number[]; sum: number; count: number }>();
  readonly buckets: number[];
  constructor(name: string, help: string, labelNames: readonly string[] = [], buckets: number[]) {
    super(name, help, 'histogram', labelNames);
    this.buckets = [...buckets].sort((a, b) => a - b);
    // Unlabelled series exist from the start, so rate() sees the first observation.
    if (labelNames.length === 0) this.series.set('', { counts: this.buckets.map(() => 0), sum: 0, count: 0 });
  }
  observe(labels: Labels, value: number): void {
    const k = labelKey(this.labelNames, labels);
    let s = this.series.get(k);
    if (!s) { s = { counts: this.buckets.map(() => 0), sum: 0, count: 0 }; this.series.set(k, s); }
    this.buckets.forEach((b, i) => { if (value <= b) s!.counts[i]++; });
    s.sum += value;
    s.count++;
  }
  lines(): string[] {
    const out: string[] = [];
    for (const [k, s] of this.series) {
      this.buckets.forEach((b, i) => out.push(`${this.name}_bucket${renderLabels(this.labelNames, k, ['le', fmt(b)])} ${s.counts[i]}`));
      out.push(`${this.name}_bucket${renderLabels(this.labelNames, k, ['le', '+Inf'])} ${s.count}`);
      out.push(`${this.name}_sum${renderLabels(this.labelNames, k)} ${fmt(s.sum)}`);
      out.push(`${this.name}_count${renderLabels(this.labelNames, k)} ${s.count}`);
    }
    return out;
  }
}

export class Registry {
  private metrics: Metric[] = [];
  private names = new Set<string>();
  register<M extends Metric>(m: M): M {
    if (this.names.has(m.name)) throw new Error(`duplicate metric ${m.name}`);
    this.names.add(m.name);
    this.metrics.push(m);
    return m;
  }
  counter(name: string, help: string, labelNames: readonly string[] = []) { return this.register(new Counter(name, help, labelNames)); }
  gauge(name: string, help: string, labelNames: readonly string[] = [], collect?: (g: Gauge) => void | Promise<void>) {
    return this.register(new Gauge(name, help, labelNames, collect));
  }
  histogram(name: string, help: string, labelNames: readonly string[], buckets: number[]) { return this.register(new Histogram(name, help, labelNames, buckets)); }

  /** Runs every gauge's collect callback (failures leave that gauge empty), then renders text. */
  async render(): Promise<string> {
    await Promise.all(this.metrics.map(async (m) => {
      if (m instanceof Gauge) await m.collect().catch(() => m.reset());
    }));
    const out: string[] = [];
    for (const m of this.metrics) {
      out.push(`# HELP ${m.name} ${escapeHelp(m.help)}`, `# TYPE ${m.name} ${m.kind}`, ...m.lines());
    }
    return out.join('\n') + '\n';
  }
}

export const CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** Process-level metrics (memory, event-loop delay, uptime) under a component prefix. */
export function processMetrics(reg: Registry, prefix: string): void {
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  const startedAt = Date.now() / 1000;
  reg.gauge(`${prefix}_process_resident_memory_bytes`, 'Resident set size in bytes.', [], (g) => g.set({}, process.memoryUsage().rss));
  reg.gauge(`${prefix}_process_heap_used_bytes`, 'V8 heap used in bytes.', [], (g) => g.set({}, process.memoryUsage().heapUsed));
  reg.gauge(`${prefix}_process_start_time_seconds`, 'Process start time, seconds since the Unix epoch.', [], (g) => g.set({}, startedAt));
  reg.gauge(`${prefix}_event_loop_delay_p99_seconds`, 'Event-loop delay, 99th percentile since the previous scrape.', [], (g) => {
    g.set({}, loop.percentile(99) / 1e9);
    loop.reset();
  });
}
