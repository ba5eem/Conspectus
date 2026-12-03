# ADR 0035: Analytics, reports and archives at full free-tier scale; Excel removed

**Status:** accepted (S27 follow-up, owner-approved scope check, 2026-12-02). Measurements are local (Docker Desktop on the dev Mac), not production numbers. Results: TESTING.md, "Background jobs at full free-tier scale".

## Context

ADR 0034 found that analytics, PDF reports and the complete archive failed on a full free-tier event (100 devices × 72 h × one reading per 10 s = 2.59 M readings): a 30 s query limit for analytics, and event-database OOM kills (256 MiB) that reset every connection and crashed the worker. The owner approved fixing them, asked to remove native Excel export, and ruled out simply raising memory limits or query timeouts.

## Findings (measured per query, per backend, per cgroup)

1. **Every event database permanently held ~81 MiB** in the worker's main connection: the startup migrations (`CREATE EXTENSION postgis` and the schema) grew that backend, and a PostgreSQL backend keeps freed memory for as long as it lives. That was a third of the container before any job started.
2. **The coverage hull built geometries of every position inside the database.** One collection of 2.59 M points, or one per device with hashing or sorting, got the whole database container OOM-killed by itself.
3. **Two heavy backends at once.** The archive ran analytics and the report on a 2-connection pool, and the analytics backend kept its memory while the report's grew (peak 186–205 MiB private).
4. The report's movement figure drew 100 × 1500 points: the worker peaked at 190 MiB of 256, and `Math.min(...points)` overflowed the call stack.
5. Battery first/last built arrays of every reading (8.6 s, 51 MiB); the overview used `count(DISTINCT device_id)` (62 MiB).
6. The archive's four ordered exports each sorted all 2.59 M rows with payloads (~1 GB of temp files each).
7. Analytics and reports ran inline in the worker's main loop, so live processing stopped for the length of a job (about a minute at full scale).

Not the cause: dirty page cache. Dirty and writeback pages stayed at zero; the kills came from fast anonymous growth.

## Decisions

- **Short-lived connections for heavy work** (`withJobConnection` in the worker). Migrations, each analytics run, each report and each archive get their own single connection, closed at the end, so a job's queries run one after another in one backend and its memory goes back to the system. The archive's chunk-writer pool closes idle connections after 60 s. Worker connections carry `application_name` for diagnosis.
- **One heavy job at a time, in the background.** Analytics, reports and archives share one slot. Telemetry processing continues while a job runs. Analytics and reports still wait for an empty backlog (ADR 0013). This replaces "a report waits while an archive is built" (ADR 0033).
- **Streaming convex hull.** The worker reads positions in batches (physical order, no sort) and keeps only the running hull's vertices (monotone chain). PostGIS then measures the hull's geodesic area exactly as before, so results are identical (hand-derived analytics tests unchanged).
- Battery first/last by per-device index lookups; overview without `DISTINCT`.
- **Figure budget.** The report and archive movement figures draw at most 20,000 points in total (per device: 20,000 / devices, between 50 and 1500). Chart helpers find min/max without argument spreading.
- **Ordered exports without sorting.** Event migration 0014 replaces the `(measured_at)` index with `(measured_at, id)`. The archive reads the table alone (device keys mapped in the worker), with sorting disabled only around those reads, so rows come in order from the index. Readings are stored roughly in time order, so the table is read near-sequentially. One full ordered read went from 27 s with 961 MB of temp files to 21 s with none.
- **Archive quota 768 MiB** (was 512). Measured: 217 MiB for the complete free-tier event (12.6% of its 1.72 GB database). An event filling its 4 GiB storage quota would need ~520 MiB at that ratio; 768 MiB leaves ~1.5× for less compressible payloads. Two archives are kept, as before.
- **Native Excel removed** (owner decision, SPEC §0.13): the `xlsx.ts` writer, the archive file, its manifest field and the UI and spec mentions. JSON Lines with original payloads is the primary raw format; CSV, GeoJSON and Parquet remain for analysis and interoperability.
- **Unchanged:** event database and worker memory limits (256 / 256 MiB), CPU limits, and query limits (analytics and report 30 s per query, archive 300 s per read).

## Results on the 2.59 M-reading dataset, with live free-tier ingestion running

Analytics 60 s, report 60 s (19 pages), archive 530 s (217 MiB; slowest single read 117 s against the 300 s limit). Zero OOM kills and zero worker restarts. Database private memory peaked at 125 MiB (was 186–205), worker at 113 MiB (report alone was 190). Ingestion: 9,001 of 9,001 readings stored, p50 5 ms, p99 37 ms. See TESTING.md.

## Consequences

- While a heavy query holds the event database's single CPU, live processing (map updates, alerts) can lag by up to ~16 s (p99 12.5 s, median unaffected). Ingestion and storage are not affected. More CPU for the event database would remove it; that is a capacity decision for production, not done here.
- An archive of a full event takes about 9 minutes on this machine; the UI shows progress.
- Archives are stored in the event database and count towards its storage size; an event close to its 4 GiB quota that builds archives during live operation could reach the quota (ingestion answers 507).
