import { z } from 'zod';

/** Research analytics (ADR 0013): request parameters and result shape, shared by worker, API, web and PDF. */
export const analyticsParamsSchema = z.object({
  includeTest: z.boolean().default(false),
  outlierMethod: z.enum(['zscore', 'iqr']).default('zscore'),
  /** z-score: |z| above this; IQR: beyond this many IQRs outside the quartiles. */
  outlierThreshold: z.number().min(0.5).max(10).optional(),
});
export type AnalyticsParams = z.output<typeof analyticsParamsSchema>;
export const defaultOutlierThreshold = (m: 'zscore' | 'iqr') => (m === 'zscore' ? 3 : 1.5);

export interface FieldStats {
  n: number; min: number | null; max: number | null; mean: number | null; median: number | null;
  stddev: number | null; p05: number | null; p95: number | null; q1: number | null; q3: number | null;
}

export interface DeviceAnalytics {
  deviceId: string;
  name: string;
  messages: number;
  positions: number;
  first: string | null;
  last: string | null;
  interval: { median: number | null; p90: number | null; max: number | null; cv: number | null };
  gaps: { thresholdSeconds: number | null; count: number; totalSeconds: number; longestSeconds: number };
  /** Share of the observation window not inside gaps (see methods). */
  availability: number | null;
  uptimeSeconds: number | null;
  /** Only for regular reporters (interval CV below 0.5); otherwise null with lossNote. */
  estimatedMissing: number | null;
  lossNote: string | null;
  lateArrivals: number;
  delay: { median: number | null; p95: number | null; delayedOver60s: number };
  distanceMeters: number | null;
  derivedSpeed: { median: number | null; p95: number | null; max: number | null } | null;
  battery: { first: number | null; last: number | null; min: number | null; ratePerHour: number | null } | null;
  fields: Record<string, FieldStats>;
  outliers: number;
}

export interface AnalyticsResult {
  version: 1;
  generatedAt: string;
  params: AnalyticsParams & { outlierThreshold: number };
  window: { start: string; end: string; seconds: number; basis: string };
  overview: {
    messages: number; devices: number; devicesWithData: number; positions: number;
    first: string | null; last: string | null; rejectedRetained: number; lateArrivals: number; alerts: number; annotations: number;
  };
  schema: { version: number | null; numericFields: { name: string; label: string; unit: string | null; semantic: string | null }[]; mapping: Record<string, string> };
  devices: DeviceAnalytics[];
  fields: Record<string, {
    overall: FieldStats;
    histogram: { from: number; to: number; count: number }[];
    trend: { t: string; mean: number; n: number }[];
  }>;
  outliers: { deviceId: string; field: string; measuredAt: string; messageId: string; value: number; score: number }[];
  geofences: { name: string; enters: number; exits: number; timeInside: { deviceId: string; seconds: number }[] }[];
  alerts: { total: number; byKind: Record<string, number>; bySource: { source: string; count: number }[]; byDevice: { deviceId: string; count: number }[]; timeline: { t: string; count: number }[] };
  /** Device groups (ADR 0022): aggregates of member devices, for group comparison. */
  groups?: { id: string; name: string; color: string; devices: string[]; messages: number; meanAvailability: number | null; distanceMeters: number | null; outliers: number; fieldMeans: Record<string, number | null> }[];
  spatial: null | { bbox: [number, number, number, number]; hullAreaKm2: number | null; cellSizeDeg: number; cells: [number, number, number][] };
  methods: string[];
  limitations: string[];
}
