import type { Sql } from 'postgres';
import { defaultOutlierThreshold, type AnalyticsParams, type AnalyticsResult, type DeviceAnalytics, type FieldStats } from '#shared/analytics.ts';
import type { TelemetrySchema } from '#shared/telemetry.ts';

/**
 * Research analytics (ADR 0013). Conventional statistics in SQL inside this event's bounded worker
 * container, in one REPEATABLE READ / READ ONLY snapshot with per-statement timeouts. Every metric
 * is computed only when the data supports it; otherwise it is null and the reason is listed.
 */
export type RunParams = AnalyticsParams & { windowStart: string; windowEnd: string };

const STATEMENT_TIMEOUT = '30s';
const MAX_FIELDS = 12;
const HIST_BINS = 20;
const TREND_BUCKETS = 60;
const GRID = 40;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (d: unknown): string | null => (d ? new Date(d as string).toISOString() : null);

/** Convex hull (Andrew's monotone chain) of [lon, lat] points in the plane, as PostGIS/GEOS computes it. */
export function convexHull(pts: [number, number][]): [number, number][] {
  if (pts.length < 3) return pts.slice();
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper: [number, number][] = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

function stats(r: any): FieldStats {
  return { n: Number(r?.n ?? 0), min: num(r?.min), max: num(r?.max), mean: num(r?.mean), median: num(r?.median), stddev: num(r?.sd), p05: num(r?.p05), p95: num(r?.p95), q1: num(r?.q1), q3: num(r?.q3) };
}

export async function computeAnalytics(sql: Sql, params: RunParams): Promise<AnalyticsResult> {
  const T = params.includeTest;
  const k = params.outlierThreshold ?? defaultOutlierThreshold(params.outlierMethod);
  const ws = new Date(params.windowStart);
  const we = new Date(params.windowEnd);
  const W = Math.max((we.getTime() - ws.getTime()) / 1000, 1);
  const methods: string[] = [];
  const limitations: string[] = [];

  return sql.begin('ISOLATION LEVEL REPEATABLE READ READ ONLY', async (tx: any) => {
    await tx.unsafe(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);

    const [schemaRow] = await tx`SELECT version, definition FROM schema_versions ORDER BY version DESC LIMIT 1`;
    const schema: TelemetrySchema | null = schemaRow?.definition ?? null;
    const mapping = (schema?.mapping ?? {}) as Record<string, string>;
    const semanticOf = Object.fromEntries(Object.entries(mapping).filter(([, f]) => f).map(([s, f]) => [f, s]));
    const numericAll = (schema?.fields ?? []).filter((f) => (f.type === 'number' || f.type === 'integer') && f.name !== mapping.latitude && f.name !== mapping.longitude);
    const numeric = numericAll.slice(0, MAX_FIELDS);
    if (numericAll.length > MAX_FIELDS) limitations.push(`Only the first ${MAX_FIELDS} numeric fields of the schema are analysed (${numericAll.length} defined).`);
    if (!schema) limitations.push('No telemetry schema is defined, so no field statistics, positions or semantic metrics can be computed.');

    // ---- Per-device reporting: intervals, gaps, delays ----
    const rows = await tx`
      WITH m AS (SELECT r.id, r.device_id, r.measured_at, r.received_at FROM telemetry_raw r WHERE (${T}::boolean OR NOT r.is_test)),
      iv AS (
        SELECT device_id, measured_at,
               extract(epoch FROM measured_at - lag(measured_at) OVER w)::float8 AS gap,
               extract(epoch FROM received_at - measured_at)::float8 AS delay
        FROM m WINDOW w AS (PARTITION BY device_id ORDER BY measured_at, id)),
      med AS (SELECT device_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY gap) AS med FROM iv WHERE gap IS NOT NULL GROUP BY device_id),
      agg AS (
        SELECT iv.device_id, count(*)::int AS n, min(iv.measured_at) AS first, max(iv.measured_at) AS last,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY gap) AS p90, max(gap) AS max_gap,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY delay) AS delay_med,
               percentile_cont(0.95) WITHIN GROUP (ORDER BY delay) AS delay_p95,
               count(*) FILTER (WHERE delay > 60)::int AS delayed,
               count(*) FILTER (WHERE gap > greatest(3 * med.med, 30))::int AS gap_n,
               coalesce(sum(gap) FILTER (WHERE gap > greatest(3 * med.med, 30)), 0)::float8 AS gap_total,
               stddev_samp(gap) FILTER (WHERE gap <= greatest(3 * med.med, 30))
                 / nullif(avg(gap) FILTER (WHERE gap <= greatest(3 * med.med, 30)), 0) AS cv,
               coalesce(sum(round(gap / med.med) - 1) FILTER (WHERE med.med > 0 AND gap > 1.5 * med.med), 0)::int AS missing
        FROM iv LEFT JOIN med USING (device_id) GROUP BY iv.device_id)
      SELECT d.id, d.device_key, d.name, agg.n, agg.first, agg.last, agg.p90, agg.max_gap, agg.delay_med, agg.delay_p95, agg.delayed,
             agg.gap_n, agg.gap_total, agg.cv, agg.missing, med.med, coalesce(s.late_count, 0)::int AS late
      FROM devices d LEFT JOIN agg ON agg.device_id = d.id LEFT JOIN med ON med.device_id = d.id
      LEFT JOIN device_state s ON s.device_id = d.id ORDER BY d.device_key`;

    const devices: DeviceAnalytics[] = rows.map((r: any) => {
      const n = Number(r.n ?? 0);
      const med = num(r.med);
      const thr = med !== null ? Math.max(3 * med, 30) : 30;
      let uptime: number | null = null;
      if (n > 0) {
        const first = new Date(r.first).getTime();
        const last = new Date(r.last).getTime();
        const lead = Math.max((first - ws.getTime()) / 1000, 0);
        const trail = Math.max((we.getTime() - last) / 1000, 0);
        uptime = Math.max(W - Number(r.gap_total) - (lead > thr ? lead : 0) - (trail > thr ? trail : 0), 0);
      }
      const cv = num(r.cv);
      const regular = med !== null && med > 0 && cv !== null && cv < 0.5;
      return {
        deviceId: r.device_key, name: r.name, messages: n, positions: 0, first: iso(r.first), last: iso(r.last),
        interval: { median: med, p90: num(r.p90), max: num(r.max_gap), cv },
        gaps: { thresholdSeconds: n > 1 ? thr : null, count: Number(r.gap_n ?? 0), totalSeconds: Number(r.gap_total ?? 0), longestSeconds: Number(r.max_gap ?? 0) },
        availability: n > 0 ? Math.min(uptime! / W, 1) : 0, uptimeSeconds: n > 0 ? uptime : 0,
        estimatedMissing: regular ? Number(r.missing) : null,
        lossNote: n < 3 ? 'too few messages to estimate loss' : regular ? null : 'irregular reporting interval (CV ≥ 0.5); loss not estimated',
        lateArrivals: Number(r.late),
        delay: { median: num(r.delay_med), p95: num(r.delay_p95), delayedOver60s: Number(r.delayed ?? 0) },
        distanceMeters: null, derivedSpeed: null, battery: null, fields: {}, outliers: 0,
      };
    });
    const byKey = new Map(devices.map((d) => [d.deviceId, d]));
    const thresholds = rows.map((r: any) => ({ device_id: r.id, thr: num(r.med) !== null ? Math.max(3 * Number(r.med), 30) : 30 }));
    methods.push(
      `Observation window: ${ws.toISOString()} to ${we.toISOString()} (${T ? 'preflight start' : 'event start'} to ${we.getTime() < Date.now() - 1000 ? 'event end' : 'analysis time'}).`,
      'Reporting interval: time between consecutive measurements of a device (by measurement timestamp). Median and 90th percentile reported.',
      'Gap: an interval longer than 3× the device\'s median interval (at least 30 s). Availability = share of the observation window not inside gaps, counting silence before the first and after the last message as gaps when longer than the threshold.',
      'Estimated missing messages: for each gap longer than 1.5× the median interval, round(gap / median) − 1 expected slots. Only computed for regular reporters (coefficient of variation of non-gap intervals below 0.5).',
      'Delay: receipt time minus measurement time (device clock); messages delayed by more than 60 s are counted.',
    );

    // ---- Positions: distance, derived speed ----
    const hasPositions = !!(mapping.latitude && mapping.longitude);
    const posRows = hasPositions ? await tx`
      WITH p AS (SELECT r.id, r.device_id, r.measured_at, ST_SetSRID(ST_MakePoint(r.lon, r.lat), 4326)::geography AS g
                 FROM telemetry_raw r WHERE r.lat IS NOT NULL AND (${T}::boolean OR NOT r.is_test)),
      s AS (SELECT device_id, ST_Distance(g, lag(g) OVER w) AS dist, extract(epoch FROM measured_at - lag(measured_at) OVER w)::float8 AS dt
            FROM p WINDOW w AS (PARTITION BY device_id ORDER BY measured_at, id))
      SELECT d.device_key, count(*)::int AS positions, coalesce(sum(dist), 0)::float8 AS dist,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY dist / dt) FILTER (WHERE dt > 0) AS v_med,
             percentile_cont(0.95) WITHIN GROUP (ORDER BY dist / dt) FILTER (WHERE dt > 0) AS v_p95,
             max(dist / dt) FILTER (WHERE dt > 0) AS v_max
      FROM s JOIN devices d ON d.id = s.device_id GROUP BY d.device_key` : [];
    for (const r of posRows) {
      const d = byKey.get(r.device_key);
      if (!d) continue;
      d.positions = r.positions;
      d.distanceMeters = r.positions > 1 ? Number(r.dist) : null;
      d.derivedSpeed = r.positions > 1 ? { median: num(r.v_med), p95: num(r.v_p95), max: num(r.v_max) } : null;
    }
    if (hasPositions) {
      methods.push('Distance travelled: sum of geodesic distances (PostGIS geography) between consecutive measured positions. GPS noise and straight lines across gaps both affect it.');
      methods.push(`Derived speed: distance / time between consecutive positions${mapping.speed ? `; the measured speed field "${mapping.speed}" is reported separately under field statistics` : ' (no speed field is mapped, so this is the only speed available)'}.`);
    } else {
      limitations.push('No latitude/longitude mapping: distance, speed, geofence time and spatial coverage are not available.');
    }

    // ---- Numeric fields: stats per device and overall, histogram, trend, outliers ----
    const fields: AnalyticsResult['fields'] = {};
    const outliers: AnalyticsResult['outliers'] = [];
    for (const f of numeric) {
      const statRows = await tx`
        WITH v AS (SELECT r.device_id, (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r
                   WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number')
        SELECT GROUPING(d.device_key) AS overall, d.device_key, count(*)::int AS n, min(v) AS min, max(v) AS max, avg(v) AS mean,
               percentile_cont(0.5) WITHIN GROUP (ORDER BY v) AS median, stddev_samp(v) AS sd,
               percentile_cont(0.05) WITHIN GROUP (ORDER BY v) AS p05, percentile_cont(0.95) WITHIN GROUP (ORDER BY v) AS p95,
               percentile_cont(0.25) WITHIN GROUP (ORDER BY v) AS q1, percentile_cont(0.75) WITHIN GROUP (ORDER BY v) AS q3
        FROM v JOIN devices d ON d.id = v.device_id GROUP BY GROUPING SETS ((d.device_key), ())`;
      const overallRow = statRows.find((r: any) => Number(r.overall) === 1);
      const overall = stats(overallRow);
      for (const r of statRows) if (Number(r.overall) === 0) { const d = byKey.get(r.device_key); if (d) d.fields[f.name] = stats(r); }
      let histogram: { from: number; to: number; count: number }[] = [];
      let trend: { t: string; mean: number; n: number }[] = [];
      if (overall.n > 0 && overall.min !== null && overall.max !== null) {
        const lo = overall.min;
        const hi = overall.max;
        if (hi === lo) histogram = [{ from: lo, to: hi, count: overall.n }];
        else {
          const w = (hi - lo) / HIST_BINS;
          const h = await tx`
            SELECT least(width_bucket((r.payload ->> ${f.name})::float8, ${lo}::float8, ${hi}::float8, ${HIST_BINS}), ${HIST_BINS}) AS b, count(*)::int AS n
            FROM telemetry_raw r WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number' GROUP BY 1`;
          const counts = new Map(h.map((x: any) => [Number(x.b), x.n]));
          histogram = Array.from({ length: HIST_BINS }, (_, i) => ({ from: lo + i * w, to: lo + (i + 1) * w, count: Number(counts.get(i + 1) ?? 0) }));
        }
        const tr = await tx`
          WITH v AS (SELECT r.measured_at, (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r
                     WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number'),
          b AS (SELECT extract(epoch FROM min(measured_at)) AS e0, extract(epoch FROM max(measured_at)) AS e1 FROM v)
          SELECT least(width_bucket(extract(epoch FROM v.measured_at), b.e0, b.e1 + 0.001, ${TREND_BUCKETS}), ${TREND_BUCKETS}) AS k,
                 to_timestamp(b.e0 + (b.e1 + 0.001 - b.e0) * (least(width_bucket(extract(epoch FROM v.measured_at), b.e0, b.e1 + 0.001, ${TREND_BUCKETS}), ${TREND_BUCKETS}) - 0.5) / ${TREND_BUCKETS}) AS t,
                 avg(v.v) AS mean, count(*)::int AS n
          FROM v, b GROUP BY 1, 2 ORDER BY 1`;
        trend = tr.map((x: any) => ({ t: iso(x.t)!, mean: Number(x.mean), n: x.n }));

        // Outliers per device (each device against its own distribution).
        const out = params.outlierMethod === 'zscore' ? await tx`
          WITH v AS (SELECT r.device_id, r.message_id, r.measured_at, (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r
                     WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number'),
          s AS (SELECT device_id, avg(v) AS mu, stddev_samp(v) AS sd, count(*) AS n FROM v GROUP BY device_id)
          SELECT d.device_key, v.message_id, v.measured_at, v.v, abs(v.v - s.mu) / s.sd AS score
          FROM v JOIN s USING (device_id) JOIN devices d ON d.id = v.device_id
          WHERE s.n >= 3 AND s.sd > 0 AND abs(v.v - s.mu) / s.sd > ${k}
          ORDER BY score DESC LIMIT 1000` : await tx`
          WITH v AS (SELECT r.device_id, r.message_id, r.measured_at, (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r
                     WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number'),
          s AS (SELECT device_id, percentile_cont(0.25) WITHIN GROUP (ORDER BY v) AS q1, percentile_cont(0.75) WITHIN GROUP (ORDER BY v) AS q3, count(*) AS n FROM v GROUP BY device_id)
          SELECT d.device_key, v.message_id, v.measured_at, v.v,
                 greatest(s.q1 - v.v, v.v - s.q3) / nullif(s.q3 - s.q1, 0) AS score
          FROM v JOIN s USING (device_id) JOIN devices d ON d.id = v.device_id
          WHERE s.n >= 4 AND s.q3 > s.q1 AND (v.v < s.q1 - ${k} * (s.q3 - s.q1) OR v.v > s.q3 + ${k} * (s.q3 - s.q1))
          ORDER BY score DESC LIMIT 1000`;
        for (const o of out) {
          const d = byKey.get(o.device_key);
          if (d) d.outliers++;
          outliers.push({ deviceId: o.device_key, field: f.name, measuredAt: iso(o.measured_at)!, messageId: o.message_id, value: Number(o.v), score: Number(o.score) });
        }
      }
      fields[f.name] = { overall, histogram, trend };

      if (semanticOf[f.name] === 'battery') {
        // First and last values by index lookup per device (S27 follow-up): array_agg of every reading took
        // 8.6 s and ~50 MiB on a full free-tier event.
        const b = await tx`
          WITH s AS (SELECT r.device_id, min((r.payload ->> ${f.name})::float8) AS min,
                            regr_slope((r.payload ->> ${f.name})::float8, extract(epoch FROM r.measured_at) / 3600.0) AS rate, count(*) AS n
                     FROM telemetry_raw r WHERE (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number' GROUP BY r.device_id)
          SELECT d.device_key, fv.v AS first, lv.v AS last, s.min, s.rate, s.n
          FROM s JOIN devices d ON d.id = s.device_id
          CROSS JOIN LATERAL (SELECT (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r WHERE r.device_id = s.device_id
            AND (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number' ORDER BY r.measured_at LIMIT 1) fv
          CROSS JOIN LATERAL (SELECT (r.payload ->> ${f.name})::float8 AS v FROM telemetry_raw r WHERE r.device_id = s.device_id
            AND (${T}::boolean OR NOT r.is_test) AND jsonb_typeof(r.payload -> ${f.name}) = 'number' ORDER BY r.measured_at DESC LIMIT 1) lv`;
        for (const r of b) {
          const d = byKey.get(r.device_key);
          if (d) d.battery = { first: num(r.first), last: num(r.last), min: num(r.min), ratePerHour: Number(r.n) >= 3 ? num(r.rate) : null };
        }
        methods.push(`Battery ("${f.name}"): first, last and minimum measured values; consumption rate is the slope of a least-squares line over time (derived estimate, units per hour; needs at least 3 readings).`);
      }
    }
    outliers.sort((a, b) => b.score - a.score);
    const outliersTop = outliers.slice(0, 50);
    if (numeric.length) {
      methods.push('Field statistics: count, minimum, maximum, mean, median, sample standard deviation, 5th/95th percentiles and quartiles over numeric values present in the original payloads (non-numeric or missing values are skipped, not imputed). Histograms use 20 equal-width bins; trends are means over 60 equal time buckets.');
      methods.push(params.outlierMethod === 'zscore'
        ? `Outliers: |z| > ${k}, with z computed against each device's own mean and standard deviation for that field (devices with at least 3 values).`
        : `Outliers: values more than ${k} × IQR below the first or above the third quartile of each device's own values for that field (devices with at least 4 values).`);
    }

    // ---- Geofences ----
    const fenceRows = await tx`SELECT id, name FROM geofences ORDER BY name`;
    const geofences: AnalyticsResult['geofences'] = [];
    if (fenceRows.length) {
      const inside = hasPositions ? await tx`
        WITH p AS (SELECT r.device_id, r.measured_at, ST_SetSRID(ST_MakePoint(r.lon, r.lat), 4326) AS geom,
                          lead(r.measured_at) OVER (PARTITION BY r.device_id ORDER BY r.measured_at, r.id) AS next_t
                   FROM telemetry_raw r WHERE r.lat IS NOT NULL AND (${T}::boolean OR NOT r.is_test)),
        t AS (SELECT * FROM jsonb_to_recordset(${tx.json(thresholds)}) AS x(device_id uuid, thr float8))
        SELECT g.id, d.device_key, sum(least(extract(epoch FROM p.next_t - p.measured_at), t.thr))::float8 AS secs
        FROM geofences g JOIN p ON ST_Contains(g.geom, p.geom) JOIN devices d ON d.id = p.device_id JOIN t ON t.device_id = p.device_id
        WHERE p.next_t IS NOT NULL GROUP BY g.id, d.device_key` : [];
      const ev = await tx`SELECT geofence_id, kind, count(*)::int AS n FROM alerts WHERE geofence_id IS NOT NULL AND (${T}::boolean OR measured_at >= ${ws}) GROUP BY 1, 2`;
      for (const g of fenceRows) {
        geofences.push({
          name: g.name,
          enters: ev.find((x: any) => x.geofence_id === g.id && x.kind === 'geofence_enter')?.n ?? 0,
          exits: ev.find((x: any) => x.geofence_id === g.id && x.kind === 'geofence_exit')?.n ?? 0,
          timeInside: inside.filter((x: any) => x.id === g.id).map((x: any) => ({ deviceId: x.device_key, seconds: Number(x.secs) })),
        });
      }
      methods.push('Time inside a geofence: for each measured position inside it, the time until the device\'s next measurement, capped at the device\'s gap threshold. Enter/exit counts come from geofence alerts.');
    }

    // ---- Alerts ----
    const alertRows = await tx`
      SELECT a.kind, coalesce(r.name, g.name, a.kind) AS source, d.device_key, a.measured_at
      FROM alerts a JOIN devices d ON d.id = a.device_id LEFT JOIN alert_rules r ON r.id = a.rule_id LEFT JOIN geofences g ON g.id = a.geofence_id
      WHERE (${T}::boolean OR a.measured_at >= ${ws})`;
    const countBy = (key: (a: any) => string) => {
      const m = new Map<string, number>();
      for (const a of alertRows) m.set(key(a), (m.get(key(a)) ?? 0) + 1);
      return [...m.entries()].sort((a, b) => b[1] - a[1]);
    };
    const buckets = 48;
    const bw = W / buckets;
    const timeline = Array.from({ length: buckets }, (_, i) => ({ t: new Date(ws.getTime() + (i + 0.5) * bw * 1000).toISOString(), count: 0 }));
    for (const a of alertRows) {
      const i = Math.floor((new Date(a.measured_at).getTime() - ws.getTime()) / 1000 / bw);
      if (i >= 0 && i < buckets) timeline[i].count++;
    }
    const alerts: AnalyticsResult['alerts'] = {
      total: alertRows.length,
      byKind: Object.fromEntries(countBy((a) => a.kind)),
      bySource: countBy((a) => a.source).map(([source, count]) => ({ source, count })),
      byDevice: countBy((a) => a.device_key).map(([deviceId, count]) => ({ deviceId, count })),
      timeline,
    };

    // ---- Spatial coverage ----
    let spatial: AnalyticsResult['spatial'] = null;
    if (hasPositions) {
      // Bounding box, count and convex hull streamed through the worker (S27 follow-up). Building geometries of
      // every position inside the database (one collection, or one per device) got the database OOM-killed on a
      // full free-tier event (2.6 M positions). Here each batch is merged into the running hull, so memory is
      // bounded by the batch and the hull's vertices; PostGIS then measures the hull's geodesic area as before.
      let hullPts: [number, number][] = [];
      const bb = { s: Infinity, w: Infinity, n: -Infinity, e: -Infinity, c: 0, km2: null as number | null };
      for await (const rows of tx`SELECT lon, lat FROM telemetry_raw WHERE lat IS NOT NULL AND (${T}::boolean OR NOT is_test)`.cursor(10_000)) {
        const pts: [number, number][] = new Array(rows.length);
        for (let i = 0; i < rows.length; i++) {
          const lon = rows[i].lon, lat = rows[i].lat;
          if (lat < bb.s) bb.s = lat; if (lat > bb.n) bb.n = lat; if (lon < bb.w) bb.w = lon; if (lon > bb.e) bb.e = lon;
          pts[i] = [lon, lat];
        }
        bb.c += rows.length;
        hullPts = convexHull(hullPts.concat(pts));
      }
      if (bb.c >= 3) {
        const wkt = `MULTIPOINT(${hullPts.map(([x, y]) => `${x} ${y}`).join(',')})`;
        const [{ km2 }] = await tx`SELECT ST_Area(ST_ConvexHull(ST_GeomFromText(${wkt}, 4326))::geography) / 1e6 AS km2`;
        bb.km2 = km2;
      }
      if (bb && bb.c > 0) {
        const cs = Math.max(Math.max(bb.n - bb.s, bb.e - bb.w) / GRID, 1e-5);
        const cells = await tx`
          SELECT floor((lat - ${bb.s}::float8) / ${cs}::float8)::int AS i, floor((lon - ${bb.w}::float8) / ${cs}::float8)::int AS j, count(*)::int AS c
          FROM telemetry_raw WHERE lat IS NOT NULL AND (${T}::boolean OR NOT is_test) GROUP BY 1, 2`;
        spatial = {
          bbox: [Number(bb.w), Number(bb.s), Number(bb.e), Number(bb.n)], hullAreaKm2: bb.c >= 3 ? num(bb.km2) : null, cellSizeDeg: cs,
          cells: cells.map((x: any) => [Number(bb.s) + (x.i + 0.5) * cs, Number(bb.w) + (x.j + 0.5) * cs, x.c] as [number, number, number]),
        };
        methods.push(`Spatial coverage: bounding box and convex-hull area (geodesic) of all measured positions; heat grid of ${GRID}×${GRID} equal-degree cells over the bounding box (message counts, not dwell time).`);
      }
    }

    // ---- Device groups: aggregates of the member devices ----
    const groupRows = await tx`
      SELECT g.id, g.name, g.color, coalesce(array_agg(d.device_key ORDER BY d.device_key) FILTER (WHERE d.id IS NOT NULL), '{}') AS devices
      FROM device_groups g LEFT JOIN device_group_members m ON m.group_id = g.id LEFT JOIN devices d ON d.id = m.device_id GROUP BY g.id ORDER BY g.name`;
    const groups = groupRows.map((g: any) => {
      const members = devices.filter((d) => g.devices.includes(d.deviceId));
      const avail = members.filter((d) => d.availability !== null);
      const dist = members.filter((d) => d.distanceMeters !== null);
      const fieldMeans = Object.fromEntries(numeric.map((f) => {
        const st = members.map((d) => d.fields[f.name]).filter((s) => s && s.n > 0 && s.mean !== null);
        const n = st.reduce((a, s) => a + s.n, 0);
        return [f.name, n ? st.reduce((a, s) => a + s.mean! * s.n, 0) / n : null];
      }));
      return {
        id: g.id, name: g.name, color: g.color, devices: g.devices,
        messages: members.reduce((a, d) => a + d.messages, 0),
        meanAvailability: avail.length ? avail.reduce((a, d) => a + d.availability!, 0) / avail.length : null,
        distanceMeters: dist.length ? dist.reduce((a, d) => a + d.distanceMeters!, 0) : null,
        outliers: members.reduce((a, d) => a + d.outliers, 0),
        fieldMeans,
      };
    });
    if (groups.length) methods.push('Group figures aggregate the member devices: message totals, mean availability, total distance, outlier counts, and field means weighted by each device\'s sample count. A device in several groups counts in each.');

    // ---- Overview ----
    const [ov] = await tx`
      SELECT count(*)::int AS n, count(lat)::int AS pos, min(measured_at) AS first, max(measured_at) AS last
      FROM telemetry_raw WHERE (${T}::boolean OR NOT is_test)`;
    const [{ rej }] = await tx`SELECT count(*)::int AS rej FROM telemetry_rejected`;
    const [{ ann }] = await tx`SELECT count(*)::int AS ann FROM annotations`;
    limitations.push(
      'Rejected payloads are a bounded diagnostic store (latest 1000), so the rejected count is a lower bound. Duplicate deliveries are acknowledged but not stored, so they are not counted.',
      'Late-arrival counts come from processing order and include any preflight test data.',
      'Statistics use the latest telemetry schema; fields renamed or removed in earlier schema versions are not merged.',
      'Device clocks are trusted for measurement times; clock drift affects intervals, gaps and delays.',
    );
    if (!T) limitations.push('Preflight test data is excluded.');

    return {
      version: 1,
      generatedAt: new Date().toISOString(),
      params: { ...params, outlierThreshold: k },
      window: { start: ws.toISOString(), end: we.toISOString(), seconds: W, basis: T ? 'preflight start to end (or now)' : 'event start to end (or now)' },
      overview: {
        messages: ov.n, devices: devices.length, devicesWithData: devices.filter((d) => d.messages > 0).length, positions: ov.pos, first: iso(ov.first), last: iso(ov.last),
        rejectedRetained: rej, lateArrivals: devices.reduce((s, d) => s + d.lateArrivals, 0), alerts: alertRows.length, annotations: ann,
      },
      schema: {
        version: schemaRow?.version ?? null, mapping,
        numericFields: numeric.map((f) => ({ name: f.name, label: f.label ?? f.name, unit: f.unit ?? null, semantic: semanticOf[f.name] ?? null })),
      },
      devices, groups, fields, outliers: outliersTop, geofences, alerts, spatial, methods, limitations,
    } satisfies AnalyticsResult;
  }) as Promise<AnalyticsResult>;
}

/** Claims and runs one pending analytics job. Returns true if a job ran. */
export type JobConnection = <T>(fn: (db: Sql) => Promise<T>) => Promise<T>;

export async function runPendingAnalytics(sql: Sql, job: JobConnection = (fn) => fn(sql)): Promise<boolean> {
  const [job_] = await sql`
    UPDATE analytics_runs SET status = 'running', started_at = now()
    WHERE id = (SELECT id FROM analytics_runs WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, params`;
  if (!job_) return false;
  try {
    const result = await job((db) => computeAnalytics(db, job_.params as RunParams));
    await sql`UPDATE analytics_runs SET status = 'done', finished_at = now(), result = ${sql.json(result as any)} WHERE id = ${job_.id}`;
  } catch (err) {
    const msg = (err as any)?.code === '57014' ? 'analytics query exceeded its time limit; narrow the data or contact the operator' : `analytics failed: ${(err as Error).message}`.slice(0, 500);
    await sql`UPDATE analytics_runs SET status = 'failed', finished_at = now(), error = ${msg} WHERE id = ${job_.id}`;
  }
  // Keep the newest 20 runs.
  await sql`DELETE FROM analytics_runs WHERE id <= (SELECT max(id) - 20 FROM analytics_runs) AND status IN ('done', 'failed')`;
  return true;
}

/** A worker restart interrupts any running job; mark it so it can be re-requested. */
export async function failInterruptedRuns(sql: Sql): Promise<void> {
  await sql`UPDATE analytics_runs SET status = 'failed', finished_at = now(), error = 'interrupted by a worker restart; run again' WHERE status = 'running'`;
}
