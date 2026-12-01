# S6 handoff: research analytics

Date: 2026-12-01 · Scope: the S6 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Analytics tab:**
  - Choose whether to include preflight test data, the outlier method (z-score or IQR, per device) and the threshold, then press **Run analysis**.
  - The run is queued and computed by the event's own worker between telemetry batches. The page polls until it's done and shows when it was generated, plus a "new data since this analysis" warning.
  - **Download JSON** saves the full result (`analytics.json`).
- **Overview:** messages, devices reporting, positions, alerts, late arrivals, rejected (retained), and the observation window.
- **Per-device table:**
  - Messages, median interval, availability, gaps (with the longest), and estimated missing messages ("n/a" with the reason when not computable).
  - Delay median and p95, distance, derived speed, battery rate and outlier count.
  - An availability bar chart.
- **Telemetry fields:** per-field statistics for every device and overall, a trend line and a histogram.
- **Alerts:** totals by kind, by source (chart), and over time.
- **Geofences:** enters, exits and time inside per device.
- **Spatial coverage:** convex-hull area and a heatmap on the map.
- **Outliers:** the top 50, with device, field, time, value, score and message id.
- **Methods and limitations:** every run explains how each figure was computed and what it can't show. No AI is used.

## Tests

- `tests/integration/analytics.test.ts`: 5 tests with hand-derived expectations: intervals, gap, availability formula, loss estimate (regular vs irregular), distance (~318 m), derived speed, battery rate (−360 %/h), stats, histogram and trend totals, z-score and IQR outliers, geofence time (75 s with gap capping), alert breakdowns, spatial grid, preflight exclusion, one active run, JSON download, owner-only and validation.
- `tests/unit/charts.test.ts`: 3 tests.
- The Playwright map test runs an analysis in the browser.
- Full suite: 104/104; Playwright: 3/3.

## Decision

[ADR 0013](adr/0013-research-analytics.md): on-request runs in the event worker, in one read-only snapshot with statement timeouts, with methods and limitations in every result; shared SVG charts instead of ECharts.

## Limitations

- Analyses use the latest schema only; up to 12 numeric fields.
- There are no device groups.
- The heatmap counts messages, not dwell time.
- A long run delays telemetry *processing* (not ingestion) while it runs.
- Not benchmarked on large datasets; statement timeouts bound each query at 30 s.
- During this work the full suite once failed every lifecycle test in a single local run, and the cause wasn't captured then. S10 later found a related test bug: the expiry test's 30 s timeout was shorter than its 90 s wait. It's fixed.
