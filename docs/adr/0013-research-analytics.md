# ADR 0013: Analytics computed by the event's own worker, on request, as conventional SQL statistics

Status: accepted (2026-12-01)

## Context
§16 asks for conventional statistical and geospatial analysis without AI, covering reporting, availability, gaps and loss, distributions, trends, comparisons, battery, distance and speed, geofence time, alerts, outliers and spatial coverage. Analytics must depend on the fields and semantic mappings actually available, must state methods and limitations, and must not fabricate figures. They must run in bounded containerized background workloads that can't overwhelm ingestion.

## Decision
- **Where it runs:** in the event's existing worker container (0.5 CPU, 128 MiB) against its own DB (1 CPU, 192 MiB). It adds no service and can't cross events.
  - The API inserts an `analytics_runs` row (event migration `0004`), with at most one pending or running run per event.
  - The worker picks a run up only when there's no telemetry backlog (`processBatch` returned 0), so ingestion and processing keep priority. Ingestion itself is never blocked, because it's the API's insert.
  - The whole computation is one `REPEATABLE READ, READ ONLY` transaction with `statement_timeout = 30s` per statement. A timeout fails the run with a clear message.
  - A restart marks an interrupted run as failed. The newest 20 runs are kept.
- **How it computes:** plain SQL and PostGIS, with no generative AI or external services. The result is one versioned JSON document (`AnalyticsResult`, `packages/shared/src/analytics.ts`):
  - **Reporting:** median and p90 interval, gaps (longer than 3× the median, at least 30 s), availability (window minus gaps, including leading and trailing silence), and delay (receipt minus measurement).
  - **Message loss:** estimated **only** for regular reporters (interval coefficient of variation below 0.5); otherwise null, with the reason.
  - **Numeric schema fields** (latest schema, up to 12): n, min, max, mean, median, sample standard deviation, p05/p95 and quartiles, per device and overall; a 20-bin histogram; a 60-bucket trend. Missing or non-numeric values are skipped, never imputed.
  - **Outliers:** z-score or IQR against each device's own distribution, with a configurable threshold.
  - **Battery** (only when mapped): first, last and minimum values, plus a least-squares rate per hour, labelled as derived.
  - **Movement** (only when lat/lon are mapped): geodesic distance, and derived speed labelled as such; a measured speed field is reported separately.
  - **Geofences:** time inside (time to the next measurement, capped at the gap threshold) and enter/exit counts from alerts.
  - **Alerts:** by kind, source, device and time.
  - **Spatial:** bounding box, convex-hull area, and a 40×40 count grid.
  - Each run carries its `methods` and `limitations` text: the bounded rejected store, unrecorded duplicates, latest-schema-only, trusted device clocks and the preflight exclusion.
- **Presentation:** an Analytics tab and a `GET /analytics.json` download.
  - Charts are dependency-free SVG builders (`packages/shared/src/charts.ts`), shared with the PDF report (S7). They use thin marks, one axis and per-mark tooltips; series colours are slot 1 of the validated reference palette (light and dark), checked with the palette validator.
  - The heat grid is drawn on the map as a heatmap layer. The UI says it shows message counts, not dwell time.
- **Not ECharts:** the spec lists ECharts, but the current charts (lines, histograms, bars) don't need a roughly 1 MB library, and the same SVG serves the PDF without a browser. This can be revisited if interactive exploration grows.

## Consequences
- Results are snapshots. The UI marks them stale when telemetry arrived after the run started, and the researcher re-runs.
- Long runs delay telemetry *processing* (map state and alerts), not ingestion, by at most the run time, which is bounded by the statement timeouts. That's acceptable at the target scale and can be revisited with a separate low-priority container if datasets grow.
- Device groups don't exist yet, so comparisons are per device.
