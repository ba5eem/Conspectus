# ADR 0012: Historical playback from per-message positions, client-side interpolation with explicit labels

Status: accepted (2026-12-01)

## Context
§15 asks for a timeline scrubber, play/pause, speed, date range, device filtering, historical positions and trails, values at a chosen time, geofence events, alerts and annotations. It must stay responsive on large datasets, label missing or interpolated data, and keep historical positions visibly distinct from live ones. Until now only the latest position per device was kept (`device_state`). Raw payloads hold positions only under schema-mapped field names, which can differ per schema version.

## Decision
- **Store the measured position per message.** Event-DB migration `0003_history.sql` adds `telemetry_raw.lat/lon`. The worker fills them as it processes each row, from the schema mapping of that row's version. The manual device location is never written there, because it isn't a measurement.
  - The migration backfills processed rows in SQL with the same rule as `extractSemantics` (numeric JSON values only), so older events gain history too.
  - An index on `measured_at` serves range queries; `(device_id, measured_at)` already existed.
- **Read API** (owner-only). Every query is a `READ ONLY` transaction with `statement_timeout = 5s`, so playback can't starve ingestion:
  - `history/summary`: per-device message and position counts, first/last time, and median reporting interval (used for gap detection).
  - `history/tracks`: positions in measurement order within `[from, to]`. Above `maxPoints` per device (default 2000 in the API, 3000 from the UI) it keeps every n-th point plus the first and last, and the response says `sampled`, `stride` and `total`. Over 60,000 points in total the request is refused (413) rather than slowing down.
  - `history/at?t=`: each device's last message at or before t (full original payload) and its next one.
  - `history/alerts`: alerts by measurement time (capped at 5000, with a `truncated` flag).
  - `annotations`: create, list and delete (timestamp, text, optional device; author recorded).
  - Preflight test data is excluded unless `includeTest=true`.
- **Position at t is computed in the browser** (`apps/web/src/playback.ts`, unit-tested):
  - within 1 s of a measurement → **measured**
  - between two measurements less than one gap threshold apart → **interpolated** (linear, labelled)
  - otherwise the last measurement → **last known**, which becomes **stale** (faded) once it's older than the gap threshold
  - The gap threshold is 3× the device's median interval, and at least 30 s. Positions are never extrapolated beyond the last measurement.
- **Separate Playback tab**, so it can't be confused with live data: an amber banner ("These are not current positions"), amber markers and trails, and a comparison table of every visible device's values at t (exact, from `history/at`, even when the tracks are sampled). Alerts and annotations appear as ticks on the scrubber that jump to their time.

## Consequences
- Two extra float columns per message: negligible at the target scale.
- Sampling is uniform by index, not time-weighted. Bursty devices keep proportionally more points in their bursts. Exact values remain available at any time.
- Times are shown in the viewer's local time zone; the API is UTC ISO 8601.
- Device groups (§15 "group filtering") don't exist yet. Filtering is per device.
