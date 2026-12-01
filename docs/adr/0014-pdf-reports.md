# ADR 0014: PDF reports rendered by the event worker with pdfkit, stored in the event DB

Status: accepted (2026-12-01)

## Context
§17 asks for professional, publication-friendly PDF reports: overview, duration, devices, geography with maps and trails, telemetry graphs, statistics, availability, geofence activity, alert history, annotations, data quality and methodology. Researchers should be able to preview and download them, incomplete data must be labelled, and generated exports must live in event-owned storage, never on the host, and not outlive the event.

## Decision
- **Rendering:** `pdfkit` (MIT) with `svg-to-pdfkit` (MIT) inside the **event's worker**, as a queued job like analytics (ADR 0013): only when there's no telemetry backlog, one at a time, inside the worker's CPU and memory limits.
  - Headless Chromium was rejected: about 1–2 GB of image and hundreds of MiB of RAM per render, too heavy for a 4 GB host.
  - Each report computes a fresh analytics snapshot. Sampled tracks (at most 1500 points per device), alerts, annotations and geofences are read in one read-only, time-limited transaction.
- **Content:**
  1. Title page with a **Final / PROVISIONAL** banner (provisional while the event is running) and an "at a glance" summary.
  2. Devices and availability (table and chart) and battery.
  3. Geographic coverage: a movement map drawn as vector SVG (measured positions only, start and end markers, geofences, grid, scale bar, north arrow, legend; devices beyond 8 are grey) plus distance and derived speed.
  4. Geofence activity.
  5. Telemetry statistics, with trend and histogram per field (up to 6 charted) and outliers.
  6. Alerts (timeline and the latest 100) and annotations.
  7. Data quality: silent devices, gaps, loss estimates, delays, late arrivals, rejected payloads, the provisional status; then limitations and the methodology from the analytics run.
  - Times are shown in the event's time zone. Every page has a footer with page numbers.
- **No basemap tiles:** server-side tile rendering would need a renderer and network access from the worker, which sits on an internal network with no egress by design. The report says the map has no basemap.
- **Fonts:** only the 14 standard PDF fonts (no font files shipped). Text is mapped to WinAnsi (`pdfText`: `≥` becomes `>=`, `−` becomes `-`, and so on).
- **Storage:** a `reports` table in the event DB (migration `0005`). The latest 5 are kept. They're served owner-only as `inline` (preview in the browser's PDF viewer, opened in a new tab, because `X-Frame-Options: DENY` forbids an iframe) or as an `attachment`. They're destroyed with the event DB.

## Consequences
- Rendering a typical report takes a few seconds and is around 30 KB.
- Text in the PDF is selectable and searchable. Tests decode the content streams to assert sections and data (`tests/pdf.ts`).
- Characters outside WinAnsi in names or annotations are replaced with `?`. Embedding an OFL font (for example Noto Sans) would fix that at about 300–500 KB per font, if needed later.
- The full event archive (§17 zip with report.pdf, Parquet, GeoJSON) remains separate stretch work.
