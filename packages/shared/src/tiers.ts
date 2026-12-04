/**
 * Limit tiers (S27 follow-up, ADR 0034; ADR 0042). Each event belongs to one tier; the tier sets limits that the
 * API enforces. Conspectus is free forever: there are no paid tiers and no prices. `free` holds the standard
 * limits every account gets, `demo` is the public demo, and `internal` is operator-only (tests, benchmarks,
 * research partners by arrangement); it isn't advertised.
 */
export const TIER_IDS = ['free', 'demo', 'internal'] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface Tier {
  id: TierId;
  label: string;
  /** Minimum spacing of readings per device, by measurement time (s). 0 = no minimum. */
  minReportIntervalSeconds: number;
  operatorOnly: boolean;
}

const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export function tiers(env: Record<string, string | undefined> = process.env): Record<TierId, Tier> {
  return {
    free: { id: 'free', label: 'Standard limits', minReportIntervalSeconds: num(env.FREE_MIN_REPORT_INTERVAL_S, 10), operatorOnly: false },
    demo: { id: 'demo', label: 'Public demo', minReportIntervalSeconds: num(env.DEMO_MIN_REPORT_INTERVAL_S, 10), operatorOnly: true },
    internal: { id: 'internal', label: 'Internal (operator)', minReportIntervalSeconds: num(env.INTERNAL_MIN_REPORT_INTERVAL_S, 0), operatorOnly: true },
  };
}

export const tierOf = (id: string | null | undefined, env?: Record<string, string | undefined>): Tier => {
  const all = tiers(env);
  return all[(id ?? 'free') as TierId] ?? all.free;
};

/** Effective minimum interval in seconds (an unknown tier falls back to the standard limits). */
export function minIntervalFor(tierId: string | null | undefined, env?: Record<string, string | undefined>): number {
  const t = tierOf(tierId, env);
  return t.minReportIntervalSeconds;
}

/** Readings closer than this to another reading from the same device are refused (10% jitter tolerance). */
export const spacingToleranceSeconds = (minInterval: number) => minInterval * 0.9;

/**
 * Within one batch: keeps readings at least `minSpacing` seconds apart (by measurement time), earliest first,
 * and returns the indexes refused. Readings with equal message ids are left to duplicate handling.
 */
export function refuseDenseInBatch(items: { idx: number; t: number; id: string }[], minSpacingMs: number): Set<number> {
  const refused = new Set<number>();
  if (minSpacingMs <= 0) return refused;
  const kept: { t: number; id: string }[] = [];
  for (const it of [...items].sort((a, b) => a.t - b.t || a.idx - b.idx)) {
    const clash = kept.find((k) => k.id !== it.id && Math.abs(k.t - it.t) < minSpacingMs);
    if (clash) refused.add(it.idx); else kept.push(it);
  }
  return refused;
}
