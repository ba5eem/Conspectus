/**
 * Product tiers (S27 follow-up, ADR 0034). Each event belongs to one tier; the tier sets limits that the API
 * enforces. Only `free` (the public beta) and `demo` are offered. `professional` and `enterprise` are named so
 * the code paths exist, but they are "coming soon" and deliberately carry no committed limits.
 * `internal` is operator-only (tests, benchmarks, research partners by arrangement); it isn't advertised.
 */
export const TIER_IDS = ['free', 'demo', 'professional', 'enterprise', 'internal'] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface Tier {
  id: TierId;
  label: string;
  /** Minimum spacing of readings per device, by measurement time (s). 0 = no minimum. null = not offered. */
  minReportIntervalSeconds: number | null;
  offered: boolean;
  comingSoon: boolean;
  operatorOnly: boolean;
}

const num = (v: string | undefined, d: number) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export function tiers(env: Record<string, string | undefined> = process.env): Record<TierId, Tier> {
  return {
    free: { id: 'free', label: 'Free beta', minReportIntervalSeconds: num(env.FREE_MIN_REPORT_INTERVAL_S, 10), offered: true, comingSoon: false, operatorOnly: false },
    demo: { id: 'demo', label: 'Public demo', minReportIntervalSeconds: num(env.DEMO_MIN_REPORT_INTERVAL_S, 10), offered: true, comingSoon: false, operatorOnly: true },
    professional: { id: 'professional', label: 'Professional', minReportIntervalSeconds: null, offered: false, comingSoon: true, operatorOnly: false },
    enterprise: { id: 'enterprise', label: 'Enterprise', minReportIntervalSeconds: null, offered: false, comingSoon: true, operatorOnly: false },
    internal: { id: 'internal', label: 'Internal (operator)', minReportIntervalSeconds: num(env.INTERNAL_MIN_REPORT_INTERVAL_S, 0), offered: true, comingSoon: false, operatorOnly: true },
  };
}

export const tierOf = (id: string | null | undefined, env?: Record<string, string | undefined>): Tier => {
  const all = tiers(env);
  return all[(id ?? 'free') as TierId] ?? all.free;
};

/** Effective minimum interval in seconds (a tier that isn't offered falls back to the free tier's). */
export function minIntervalFor(tierId: string | null | undefined, env?: Record<string, string | undefined>): number {
  const t = tierOf(tierId, env);
  return t.minReportIntervalSeconds ?? tierOf('free', env).minReportIntervalSeconds ?? 0;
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
