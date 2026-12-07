# Testing

All tests run in Docker. Vitest runs inside the `test` service, which talks to the real stack over the Compose network.

```bash
docker compose run --rm test                          # everything (starts the stack it depends on)
docker compose run --rm --no-deps test npm run test:unit   # unit only
docker compose run --rm --no-deps test npm run typecheck   # tsc
docker compose --profile e2e run --rm e2e             # browser tests (Playwright, ~2.8 GB image, on demand)
docker compose --profile monitoring up -d prometheus grafana   # then the monitoring smoke test:
docker compose run --rm -e PROMETHEUS_URL=http://prometheus:9090 -e GRAFANA_URL=http://grafana:3000 test npx vitest run tests/monitoring
```

| Layer | Location | Notes |
|---|---|---|
| Unit | `tests/unit` | Pure logic: slug rules, schema validation, crypto, admission math |
| Integration | `tests/integration` | Real API, Postgres, Redis, Mailpit; login codes are read from the Mailpit API |
| Monitoring | `tests/monitoring` | Only when `PROMETHEUS_URL` and `GRAFANA_URL` are set (skipped in the default run): targets up, rules loaded, Grafana datasource and dashboard, every panel query is valid PromQL, no anonymous access |
| Lifecycle | `tests/integration/*lifecycle*` | Real orchestrator: provision, ingest, destroy; verifies Docker resources through the socket |

The `test` container mounts the Docker socket **only** to verify that event containers, networks and volumes exist and are later removed.

CI (`.github/workflows/ci.yml`) runs gitleaks, typecheck, the full suite, the browser tests and the monitoring smoke test on every PR.

## Measurements

Local numbers from the dev Mac (Apple Silicon, Docker Desktop limited to 4 GB). **These aren't production numbers.**

### Web bundle (#70, 2026-12-07)

Production Vite build, minified (gzip). Before route splitting the landing page loaded one 2,134 kB (558 kB) entry chunk with MapLibre and every app page. After: entry 509 kB (147 kB) plus 69 kB (13 kB) CSS; MapLibre and the map view load only on map pages (1,076 kB / 292 kB JS, 70 kB / 10 kB CSS), the event workspace 295 kB (58 kB), the dashboard 144 kB (39 kB), website pages 197 kB (44 kB). A route chunk that fails to load shows "This page couldn't load" with a retry (e2e `site.spec.ts`). Latency on a slow mobile profile was not measured.

### Control plane idle (M0, 2026-12-01)

| Container | Memory |
|---|---|
| api | 38 MiB |
| orchestrator | 38 MiB |
| postgres (control) | 24 MiB |
| redis | 10 MiB |
| mailpit | 15 MiB |
| **Total** | **~125 MiB** |

Images: `conspectus/app:dev` 331 MB; `conspectus/postgis:dev` 702 MB.

### Per-event overhead, provisioning and teardown time (M1, 2026-12-01)

Source: `tests/integration/lifecycle.test.ts` prints a `MEASUREMENTS` line on every run, and `scripts/demo-lifecycle.ts`. Values from 4 local runs:

| Metric | Measured | Notes |
|---|---|---|
| Provisioning (orchestrator, `provision_ms`) | 3.8–6.8 s | Network + volume + PostGIS initdb + healthy + worker migrations + healthy + API attach |
| Provisioning (wall clock from API request) | 4.1–7.2 s | Includes the orchestrator wake-up |
| Teardown (orchestrator, `teardown_ms`) | 0.3–2.9 s | Remove worker, DB container, volume, network; verify each with 404; purge Redis |
| Teardown (wall clock from API request) | 0.5–3.8 s | |
| Event DB container memory | ~112 MiB (limit 192 MiB; 256 MiB since S27) | `shared_buffers=32MB`, `max_connections=20`, PostGIS loaded; after ingest |
| Event worker memory | 28–34 MiB (limit 128 MiB) | |
| **Per-event total** | **~145 MiB** | |
| Control plane under test load | ~270 MiB | api 48, orchestrator 42, postgres 83, valkey 33, mailpit 33 MiB |

Capacity check for the 4 GB production target: 2 events × ~145 MiB plus ~270 MiB control plane is about 560 MiB measured. The worst case at the configured limits is 2 × 320 MiB plus about 830 MiB, roughly 1.5 GiB. Dedicated per-event containers fit, so the shared-PostGIS fallback isn't needed (ADR 0007).

### S1: MQTT (2026-12-01)

API memory with the embedded MQTT broker after the full suite: about 58 MiB (it was 48 MiB before MQTT). No new container.

### S2: WebSocket (2026-12-01)

API memory after the full suite with WebSocket ingestion added: about 61 MiB (58 MiB after S1). No new container or port.

### S3: Live push (2026-12-01)

Ingestion to pushed snapshot: under 1.5 s end to end in tests, including the 200 ms debounce (was up to 2 s polling plus request time). A burst of 30 requests produced far fewer than 30 snapshots. API memory after the full suite: about 57 MiB, within the normal range.

### S4: Traefik (2026-12-01)

Traefik memory after the full suite: about 22 MiB (limit 96 MiB). API about 58 MiB. Idle WSS and MQTTS connections through Traefik stay up for more than 65 s (the Traefik v3 default read timeout would cut them at 60 s).

### S8: Event archive (2026-12-01)

`scripts/measure-archive.ts`: 50,000 messages, archive in 20 s, 3.4 MiB, worker 44 → 86 MiB peak; 120,000 messages, 24 s, 8.0 MiB, 45 → 94 MiB peak (limit 128 MiB). Memory is roughly flat in dataset size (streamed).

### S18: Monitoring (2026-12-02)

Idle, after the metrics and monitoring tests: Prometheus about 67 MiB (limit 192 MiB, 13 PIDs). Grafana 13 about 230–245 MiB (limit 320 MiB, about 144 PIDs) with `GOMEMLIMIT=200MiB`; without the soft limit it grew to its 256 MiB cgroup limit and hit the 128 PID limit, which broke its healthcheck. API and orchestrator RSS stayed about 55 and 49 MiB with metrics on. The Grafana image takes about 1.3 GB on disk.

### S27: Benchmarks (2026-12-02)

**Labelled local:** Docker Desktop 29.10 on an Apple Silicon Mac (linuxkit 7.0 arm64 VM, 8 vCPU, 3.8 GiB), not the production Droplet (1 vCPU / 2 GiB, SPEC §0.14). CPU is reported in cores used, so it can be compared with a 2-vCPU budget. Method, decisions and capacity defaults: [ADR 0033](docs/adr/0033-benchmarks-and-capacity-defaults.md).

```bash
docker compose up -d                       # the stack, with no other live events (they hold capacity)
sh scripts/bench.sh                        # every workload, about 45 min; or name some: sh scripts/bench.sh steady1s burst
DURATION_S=60 HISTORY_MESSAGES=20000 PROVISION_TRIALS=1 sh scripts/bench.sh   # quicker
```

**Method.** k6 2.4.0 (profile `bench`, 1 CPU / 512 MiB) sends all traffic through Traefik using an open arrival-rate model. A driver in the `test` image creates each workload's event with a schema (lat, lon, temp, battery), 100 devices, one geofence and one threshold rule, so the worker does representative work. It samples every Conspectus container (CPU, memory without page cache) and each event's queue depth every 2 s, then waits for the queue to drain and records database growth. Dashboard latency is the time from a reading's timestamp (devices stamp readings as they send them) to the live snapshot that first shows it. Each steady workload runs for 3 minutes. Source: `artifacts/bench/final/` (git-ignored). Totals cover the platform containers only (not k6, the driver or stress containers).

| Workload | Sent | Stored | 429 | 5xx | Ingest p50 / p95 / p99 ms | Dashboard p50 / p95 ms | Stack cores med / p95 | Stack memory med / max MiB | Max queue | DB growth MiB |
|---|---|---|---|---|---|---|---|---|---|---|
| 100 devices every 5 s | 3,601 | 3,601 | 0 | 0 | 5.1 / 7.7 / 10 | – | 0.23 / 0.33 | 480 / 498 | 6 | 3.4 |
| 100 devices every 1 s | 18,001 | 18,001 | 0 | 0 | 1.9 / 3.1 / 4.5 | – | 0.38 / 0.47 | 462 / 474 | 33 | 16 |
| … plus 20 live dashboards | 18,001 | 18,001 | 0 | 0 | 1.7 / 5.8 / 17 | 120 / 213 | 0.38 / 0.45 | 473 / 486 | 33 | 15.3 |
| Two events, 100 devices each at 1 s | 36,002 | 36,002 | 0 | 0 | 2.0 / 3.4 / 5.3 | – | 0.62 / 0.73 | 649 / 664 | 67 | 31.5 |
| … at 1 s with the public demo running | 18,001 | 18,001 | 0 | 0 | 1.8 / 3.4 / 5.9 | 116 / 208 | 0.41 / 0.49 | 665 / 687 | 33 | 15.2 |
| Bursts (2,500 then 10,000 readings at once, over 5 s background) | 14,501 | 7,299 | 74 | 0 | 4.9 / 42 / 75 | – | 0.21 / 0.41 | 471 / 501 | 1,612 | 8.3 |
| Reconnect storm (WebSocket, 100 devices offline 60 s, then flush) | 11,800 | 11,800 | 1,601 retried | 0 | ack 19 / 49 / 57 | – | 0.15 / 0.47 | 552 / 586 | 2,600 | 14.9 |
| Large history (100k stored) + 10 viewers + 10 playback readers | 3,578 | 3,578 | 0 | 0 | 1,087 / 2,882 / 3,708 | 728 / 3,847 | 0.19 / 1.28 | 474 / 625 | 40 | 0.6 |
| Large history + report, archive, analytics + 12 export downloads | 3,583 | 3,583 | 0 | 0 | 4.4 / 9.9 / 4,273 | – | 0.24 / 0.75 | 621 / 716 | 83 | 25.4 |

Notes:
- **Bursts:** the 10,000-reading burst exceeds the event cap (3,000 per 10 s). 74 requests (one per device, 100 readings each) were refused with 429 and nothing from them was stored; clients retry (the SDKs do). The 2,500 burst was fully accepted. The queue peaked at 1,612 and drained within seconds.
- **Reconnect storm:** 6,000 buffered readings arrive at once. WebSocket reconnects took 80 ms median (p95 155 ms). Rate-limit replies were retried with jitter and every reading was stored. Time to flush a device's buffer varies with how retries line up with the 10 s windows: p50 3.6 s, p95 17.4 s, max 18 s in this run (0.56 / 1.9 / 11.9 s in the previous full run).
- **Large history:** 101,500 messages loaded at the event cap in 344 s (295 msg/s sustained; the worker drained the queue 2 s after the last request). Under 10 continuous playback readers, the event database sits at its 1-CPU limit: per-request p50 (p95): state 0.5 s (2.6 s), history tracks 1.4 s (2.4 s), summary 0.9 s (2.2 s), state at time t 0.17 s (1.1 s), and ingestion 1.1 s (2.9 s). There were no errors (before the S27 fix every tracks request for this 100-device event returned 413), and nothing was lost or refused.
- **Jobs on 100k messages** (requested together, while 12 export downloads ran): analytics 6.9 s; archive 30.6 s (20.5 MiB); PDF report 36.7 s (21 pages, run after the archive by design). Worker peak 204 MiB (limit 256), event DB peak 220 MiB (limit 256; the rest of its usage is page cache). Export downloads (JSONL, CSV, GeoJSON of ~105k rows): 3.2 s median, 4.7 s max.
- **Storage:** about 1 KB per stored message (100k messages = 100 MB database; `telemetry_raw` about 800 B per row with the original payload text and indexes).
- **Per-event memory** while ingesting 100 msg/s: event DB about 140 MiB, worker about 50 MiB. With dashboards open the API grows by a few MiB.

**Provisioning and teardown** (orchestrator `provision_ms`, phases from the audit entry and container logs; 3 or 4 trials each):

| Load during provisioning | Before S27 (one run) | After (final run), median (range) | initdb ms | Teardown ms |
|---|---|---|---|---|
| none | 4,880 | 3,657 (2,799–5,292); 1,683 (1,487–2,124) in the quieter preceding run | 1,880 / 787 | 389 |
| two at once | 4,920 (second waits: 12 s wall) | 6,393 (3,100–8,504) | 3,771 | 373 |
| 100 msg/s ingestion on another event | 4,833 | 3,760 (2,950–7,906) | 1,109 | 387 |
| 6 of 8 CPUs saturated | 5,391 | 3,478 (2,933–3,557) | 1,876 | 503 |
| all 8 CPUs saturated | 6,147 | 6,008 (5,070–24,366) | 3,507 | 1,251 |
| two fsync-heavy disk writers | – | **36,884 (24,054–52,550)** | **17,670** | 8,873 |
| 2.2 GiB memory pressure | – | 1,674 (1,238–1,929) | 803 | 271 |

Disk contention explains the slow provisioning seen in earlier local test runs (5–83 s): `initdb` is fsync-bound. Before S27 the DB and worker health phases added about 2 s of polling latency and a serial worker start; both are fixed (ADR 0033). The final run came straight after the regression and browser suites, and its higher idle figures (initdb 1.9 s instead of 0.8 s) show the same disk sensitivity.

**Defects found and fixed in S27** (details in ADR 0033): Playback returned 413 for events with about 100 devices; event-database backends were OOM-killed under concurrent report, archive and exports (all connections reset); the event worker was OOM-killed building a report or an archive for 100 devices. A one-off 11-minute stall of one event's database connections (1 of 3 history runs; not reproduced since) is recorded as an open issue.

### S27 follow-up: free-tier scale, Playback vs ingestion, browser map (2026-12-02)

**Labelled local** (same Docker Desktop VM as S27). Decisions: [ADR 0034](docs/adr/0034-tiers-reporting-interval-and-full-scale-fixes.md).

```bash
docker compose run --rm -v "$PWD/artifacts/bench:/bench" test node tests/performance/driver.ts fill /bench/free72   # full free-tier event + endpoint probe
docker compose --profile e2e run --rm -e PERF=1 [-e PERF_OFFLINE=1] -e PERF_SETUP=/bench/free72/setup.json -e PERF_OUT=/bench/free72 \
  -v "$PWD/artifacts/bench:/bench" e2e npx playwright test -c tests/e2e/playwright.config.ts map-perf                  # browser map
sh scripts/bench.sh free10s           # new workloads: free10s, freehistory (PLAYBACK_USERS, STRESS_READERS)
```

**Full free-tier event.** The driver writes a complete free-tier dataset directly into a bench event's database: 100 devices × 72 h × one reading per 10 s = **2,592,000 readings**, shaped like ingested and processed rows (123-byte payloads, original text, positions), chronological across devices. Pushing that through the API would take hours at the event cap. Database size: **1.72 GB** (about 655 bytes per reading with indexes), within the 4 GiB quota with 2.4× headroom.

| Endpoint on the full event (single request, warm) | Before | After |
|---|---|---|
| `GET /state` (every live snapshot) | 130–150 ms | 2–5 ms (accepted count kept in the API) |
| `GET /history/summary` (opening Playback) | **500**, timed out at 5 s | 0.9–1.8 s |
| `GET /history/tracks`, full range, maxPoints 3000 | 3.7–5.0 s, some 500s | 3.3–5.7 s, 15 s limit (no failures) |
| `GET /inspector` (Setup tab) | **over 5 minutes** | 6–46 ms (event migration 0013) |
| state at t, alerts, telemetry page, device series, capacity | 2–150 ms | unchanged |
| Exports of the whole event | – | JSONL 821 MiB in 14 s, CSV 284 MiB in 17 s, GeoJSON 586 MiB in 9 s |

**Ingestion while researchers use Playback** (full event; 100 devices at 10 s through Traefik; 5 live dashboards; 5 Playback users opening (summary + full-range tracks) and scrubbing every 2 s; 3 min):

| Run | Stored / sent | Ingest p50 / p95 / p99 ms | Dashboard p50 / p95 ms | Playback reads p50 / p99 |
|---|---|---|---|---|
| Shared pool, before the fixes | 66 / 630 (564 failed after 60 s) | 60,000 (timeouts) | – | 5 s / 60 s |
| After all fixes | **1,801 / 1,801** | **7.5 / 26 / 45** | 184 / 287 | 14 ms / 8.2 s (queued tracks) |
| … plus 10 stress readers hitting every history endpoint every second | **1,201 / 1,201** | **11 / 48 / 114** | 208 / 296 | 7 ms / 6.6 s; 5 queue-full 503s |

The S27 "large history" run (10 stress readers, 100k readings) had ingest p50 1,087 ms; this one has 25× the data and ingestion is unaffected. The event database sat at its 1-CPU limit during the stress run (p50 0.86 cores).

**Browser map with 100 devices** (headless Chromium in the e2e container, software WebGL via SwiftShader: a pessimistic floor, not a user's GPU; Map tab of the full event; free-tier traffic):

| Phase | OpenFreeMap basemap | Offline grid, before throttle | Offline grid, after throttle |
|---|---|---|---|
| Open to live map | 3.4–9.0 s | 13.4 s | 8.1 s |
| Idle | 53–56 fps | 55 fps | 57 fps |
| Pan/zoom, no updates | 12.6 fps | 31 fps | 21 fps |
| Live updates at 10 readings/s | 12–30 fps | 19.7 fps, 2.5 s long tasks/min | **36.3 fps, 1.7 s long tasks/min** |
| All 100 devices update at once | 46–49 fps | 57 fps | 55 fps |
| Pan/zoom during updates | 4.3–4.7 fps | 13.1 fps | 13.9 fps |
| JS heap start → end | 25 → 25 MiB | 17 → 17 MiB | 16 → 16 MiB |

With the real basemap, software rendering of tiles dominates and varies from run to run (it depends on which tiles are fetched). The offline grid isolates Conspectus' own layers and UI. Live snapshots were about 3.5 per second before the throttle (at most one per second per event since this follow-up, ADR 0034). No memory growth across a 2.5-minute run.

**Background jobs at full free-tier size: fixed** (owner-approved, [ADR 0035](docs/adr/0035-background-jobs-at-full-scale.md)). Earlier in this follow-up, analytics, the PDF report and the complete archive failed on the full event (30 s limit; event database OOM kills). The results after the fix are below.

**Database stall (S27).** Not reproduced by the exact original sequence, by the same load, or by detaching and re-attaching the API from the event network (sockets fail immediately and the pool reconnects; requests 14–40 ms throughout). Safeguards are in place (ADR 0034).

### Background jobs at full free-tier scale (2026-12-02)

**Labelled local.** Dataset: the 2.59 M-reading free-tier event (`driver.ts fill`). Memory: cgroup `memory.stat` anonymous and current memory sampled every 0.2–0.25 s in the event database and worker containers. Per query: peak private memory measured as `VmHWM − RssFile − RssShmem` in a fresh backend.

| Analytics query on 2.59 M readings | Time | Peak private memory |
|---|---|---|
| Per-device intervals and gaps (window + percentiles) | 4.1 s | ~28 MiB (127 MB sort spilled to disk) |
| Positions: distance, derived speed | 6.3 s | 74 MiB |
| Field statistics (GROUPING SETS percentiles) | 3.5 s | 28 MiB |
| Outliers | 2.3 s | 27 MiB |
| Battery, before (array_agg of every reading) | 8.6 s | 51 MiB |
| Geofence time inside | 3.6 s | 46 MiB |
| Overview, before (`count(DISTINCT)`) | 1.9 s | 62 MiB |
| Coverage hull, before (one collection, or per device hashed or sorted) | – | **database OOM-killed** |
| Worker migrations at startup, before (kept by the main connection for its lifetime) | – | **81 MiB, permanently** |

| Job on the full event (alone) | Before | After |
|---|---|---|
| Analytics | failed (30 s limit, then OOM with longer limits) | **54 s**, DB anon max 144 MiB, no OOM |
| PDF report | failed (worker restart, then call-stack overflow) | **63 s**, 16 pages, worker 190 → 113 MiB after the figure budget |
| Complete archive | failed (OOM) | **391–401 s, 217 MiB**, DB anon max 128 MiB (was 186–205) |

**All three requested together, with live free-tier ingestion for 15 minutes** (100 devices every 10 s through Traefik, 20 live dashboards; 3 heavy jobs run one at a time in the background):

| | Result |
|---|---|
| Analytics / report / archive | done in 60 s / 120 s (60 s waiting) / 530 s; archive 217 MiB |
| Archive parts | analytics 60 s, report 6 s (reuses analytics), JSONL 822 MiB in 87 s, CSV 284 MiB in 84 s, Parquet 129 MiB in 117 s, GeoJSON 530 MiB in 50 s |
| OOM kills / worker restarts | 0 / 0; DB anon max 125 MiB, worker 113 MiB |
| Ingestion | 9,001 / 9,001 stored; p50 5.4 ms, p95 17 ms, p99 37 ms, max 215 ms |
| Dashboard update latency | p50 259 ms, p95 1.4 s, p99 12.5 s, max 15.9 s (processing lags while a heavy query holds the event database's single CPU) |

Archive quota: 768 MiB (was 512). The full free-tier event's archive is 217 MiB (12.6% of its 1.72 GB database); an event filling its 4 GiB storage quota would need ~520 MiB at that ratio.

Ordered export read of all 2.59 M rows: 27.3 s with 961 MB of temp files (sort) → 21.5 s with none (index `(measured_at, id)`, event migration 0014).

### M1 test inventory

`docker compose run --rm test`: **171 tests in 32 files, all passing** (about 2 min locally). The TLS tests (MQTTS, HTTPS, WSS through Traefik) need `sh scripts/dev-certs.sh` first; CI runs it, and those tests are skipped (and reported) without the CA. The routing suite includes one deliberate 65 s idle wait.

| File | Covers |
|---|---|
| `unit/config.test.ts` | Slug rules, reserved slugs |
| `unit/telemetry.test.ts` | Schema definitions, semantic mapping, message validation, lifecycle windows, AES-GCM, CSV |
| `unit/specs.test.ts` | Orchestration boundary: allowlisted images, no privileged/host mounts/host network, cap drop, internal networks, name validation |
| `integration/health.test.ts` | Stack health, Mailpit |
| `integration/auth.test.ts` | Email-code flow via Mailpit, single use, lockout, rate limit, logout |
| `integration/events.test.ts` | Validation, admission control (max 2 overlapping), slug reuse, destroying an unprovisioned event |
| `integration/lifecycle.test.ts` | Real provisioning, schema versions, devices (manual/CSV/revoke), ingestion semantics, out-of-order, geofence and threshold alerts, simulator, JSONL/CSV export, memory, manual destroy with verified removal, no re-provisioning, automatic expiry destroy |
| `integration/isolation.test.ts` | Cross-user API access, cross-event tokens, separate containers/volumes/credentials, no network path from event A to event B or the control plane, independent teardown |
| `integration/web.test.ts` | SPA bundle (landing page, MapLibre + OpenFreeMap), SPA route fallback |
| `integration/mqtt.test.ts` | MQTT: auth refusals, topic ACL (foreign/wildcard subscribe denied, foreign/retained publish disconnects), PUBACK only after commit, ack-topic results, duplicates, invalid JSON, QoS 0, shared pipeline/exports, cross-event isolation, revoke/rotate disconnect, TLS, simulator over MQTT, destroy disconnects |
| `integration/websocket.test.ts` | WebSocket: refusals before upgrade (bad token, unknown event, other event's token), first-frame auth (wrong token, early telemetry, 5 s timeout), ack only after commit, per-message results, duplicates, in-order acks for pipelined frames, ping, unknown type, bad JSON stored as rejected, oversized batch, 1 MiB frame limit (1009), shared pipeline/exports, cross-event isolation, revoke/rotate close (4401), simulator over WebSocket, destroy closes |
| `integration/live.test.ts` | Live push: 401/403 (foreign Origin)/404 (other user, unknown)/409 (not live) before upgrade, initial snapshot matches GET /state, push on ingestion (<1.5 s), worker position, threshold alert, device registration, burst coalescing and fan-out to two dashboards, logout closes 4401, destroy closes 4409 |
| `unit/hosts.test.ts` | Host classification (app, event, reserved, nested, look-alike), event-host path rewriting, event URLs, proxy trust |
| `integration/routing.test.ts` | Through Traefik: app host and security headers, event URLs, event-host ingestion and redirect, control-plane routes 404 on event hosts, reserved/nested subdomains, owner-only slug lookup, host-only cookie, HTTPS wildcard cert and TLS 1.1 refused, WSS and MQTTS idle > 60 s |
| `unit/playback.test.ts` | Gap threshold, binary search, measured/interpolated/last-known/stale rules, trails |
| `integration/history.test.ts` | Playback API: summary and intervals, test-data toggle, track order with late arrivals, sampling, time windows, state at t (payload, next, no-position messages), alerts by time, annotations CRUD and validation, owner-only, input validation, migration backfill |
| `unit/charts.test.ts` | SVG chart builders: ticks, number formatting, escaping, tooltips, empty states |
| `integration/analytics.test.ts` | Analytics with hand-derived expectations: intervals, gaps, availability formula, loss (regular vs irregular), distance, derived speed, battery rate, field stats/histogram/trend, z-score and IQR outliers, geofence time with gap cap, alert breakdowns, spatial grid, preflight exclusion, single active run, JSON download, owner-only, validation |
| `integration/reports.test.ts` | PDF reports: worker generation, single active job, inline/attachment headers, page-count range, decoded text for every section, data and honest labels (provisional, silent devices, time zone, no tokens), owner-only, file-name validation |
| `integration/archive.test.ts` | Event archive: worker build, single job, download size and SHA-256, unzip, layout, manifest checksums and completeness, original payload key order, CSV quoting, Parquet read-back, no Excel (removed, SPEC §0.13), GeoJSON, alerts, annotations, analytics, report, diagnostics, credential scan, 24 h expiry (410), delete, owner-only, GeoJSON export |
| `unit/lorawan.test.ts` | DevEUI normalization, Cayenne LPP reference vectors and round trip, TTN and ChirpStack mapping, retries, ignored events, invalid bodies |
| `integration/lorawan.test.ts` | LoRaWAN webhooks: DevEUI registration, TTN and ChirpStack end to end, duplicates on retry, Cayenne LPP decoder, unknown DevEUI (202), schema rejection, 400s, token auth matrix, owner-only, event-host route, simulator as both servers |
| `integration/collaborators.test.ts` | Roles: invitation email, shared listing with role, observer allow and deny matrix, administrator rights and limits, invite validation, role change and re-invite, revocation (404, live socket 4401), audit trail, strangers 404 |
| `unit/ipallow.test.ts` | CIDR parsing and matching (IPv4, IPv6, mapped) |
| `integration/public.test.ts` | Public events and IP allowlists: private default, exact disclosure and redaction, anonymous access limits, owner-only validated settings, lockout guard, dashboard denial, spoofed forwarded headers ignored, ingestion allowlist on REST, WebSocket, MQTT direct and over TLS proxy, LoRaWAN |
| `integration/admin.test.ts` | Platform admin: invisible to non-operators, payload-free overview, read-only resource stats (token-protected, Conspectus-only), settings and enforcement (creation pause, quota, capacity, maintenance scope, paused registrations), suspend and unsuspend, retry provisioning and destruction, operator removal with owner email, audit, typed settings storage |
| `integration/status-feedback.test.ts` | Status page (real samples, no internals, notices, maintenance) and feedback (kinds, auth, strict diagnostics, path stripping, operator email, triage, audit) |
| `unit/demo.test.ts` | Demo scenarios valid, bounded, continuous, deterministic |
| `integration/demo.test.ts` | Demo off by default; real event provisioned and fed through ingestion; anonymous state, meta and tracks; no tokens; read-only; researcher capacity unaffected; system account suspended; disabling destroys |
| `integration/groups.test.ts` | Device groups: CSV grouping, CRUD and validation, group- and device-targeted rules, analytics aggregates, observer read-only, delete cascade |
| `integration/templates.test.ts` | Templates: built-ins, applied after provisioning, save and recreate (groups, group rules; device rules excluded), privacy, unknown IDs, deletion |
| `integration/pwa.test.ts` | Manifest and icons (real PNG sizes), service worker headers and scope, no API caching, shell links |
| `e2e/ui.spec.ts` (Playwright, profile `e2e`) | 11 browser tests (incl. observer view, anonymous public page, platform admin, status page and feedback, live demo, device groups, templates, installable app): landing page, sign-in UI with a Mailpit code, live map canvas, live update pushed over the live socket with no polling requests, playback tab (banner, scrubber ends, values, annotation), analytics run and results, report generation and PDF fetch, archive build and download, LoRaWAN integration creation, device detail panel with warning highlight |

### Not covered by automated tests (honest gaps)

- Browser tests run in headless Chromium with SwiftShader WebGL. Map tiles load from OpenFreeMap over the internet, and the tests don't depend on tile content.
- The Grafana dashboard's rendering was reviewed manually from a Playwright screenshot (`docs/monitoring/grafana-overview.png`). The automated test checks provisioning and that every panel query is valid, not how panels look.
- No alert is driven into a firing state by a test. Rules are checked for load health and valid expressions only.
- Code expiry (10 min) isn't exercised in real time; it's enforced by the `expires_at > now()` query.
- Recovery after an orchestrator crash mid-provision depends on lease expiry (3 min). The code path exists, but no automated test kills the orchestrator mid-run.

## Live acceptance on production (S31, 2026-12-03)

**DigitalOcean measurement** (Droplet, 1 vCPU / 2 GiB). `scripts/live-acceptance.ts` over the public URL, run from the dev Mac with an operator session:

```bash
docker compose run --rm -e LIVE_BASE=https://conspectus.cyclebyte.dev -e LIVE_SESSION=<cx_session cookie> test node scripts/live-acceptance.ts
```

Result: **19/19 checks passed**: HTTPS session, event created (no preflight), stack provisioned, geofence and rule, REST on the event host (accepted 2), duplicate detected, WebSocket over TLS, MQTT over TLS on 8883 (PUBACK after commit), all readings processed with positions, geofence and threshold alerts, JSONL and CSV exports, PDF report, complete archive, destroy, every removal verified (7 steps), receipt signature verified offline, ingestion closed (404).

| Measurement | Result |
|---|---|
| Provisioning (orchestrator `provision_ms`) | 8,525 ms (8,715 ms in an earlier run); 14,289 ms wall from the API request |
| Teardown with verification (`teardown_ms`) | 554 ms; 1,091 ms wall |
| REST request, 2 readings, Mac → server over the internet | 803 ms |
| MQTT over TLS connect + publish + ack | 1,178 ms |
| PDF report (4 readings, 6 pages) | 2,784 ms |
| Archive (32,283 bytes) | 2,763 ms |

One run, tiny dataset: functional proof with timings, not a capacity benchmark (load tests on the Droplet are still to do). Two script defects were found and fixed on the way: production refuses `preflightSeconds` (development only), and with no preflight readings must be stamped after the event start.

## Public website pages (S32)

```bash
docker compose run --rm test npx vitest run tests/integration/site.test.ts       # metadata, sitemap, robots, bundle
docker compose --profile e2e run --rm e2e npx playwright test -c tests/e2e/playwright.config.ts site
docker compose --profile e2e run --rm -e VISUAL=1 -v "$PWD/artifacts/visual:/app/test-results" e2e npx playwright test -c tests/e2e/playwright.config.ts site   # + 72 screenshots
```

`site.test.ts` (5): every page is served with its own title, description and canonical link (also with a trailing slash or query string), appears in `sitemap.xml` and `robots.txt`, injected metadata is escaped, and the pages ship as a separate lazy chunk. `site.spec.ts` (4 + 6 screenshot runs): every page renders its heading and the four footer sections at 390 px with no horizontal overflow and no console errors; navigation between pages is client-side and updates the title and canonical link; axe (WCAG 2 A/AA) finds no serious or critical violations on the landing, pricing and all eleven pages in light and dark themes. Last result (2026-12-03): 5/5 and 10/10; screenshots reviewed at desktop, tablet and phone sizes in both themes. Fixed during review: links inside cards relied on colour alone (axe), and bands, a long inline code sample and chart labels overflowed at phone width.

## Visual review and accessibility (S26)

```bash
docker compose --profile e2e run --rm -e VISUAL=1 -v "$PWD/artifacts/visual:/app/test-results" e2e npx playwright test -c tests/e2e/playwright.config.ts visual
```

Seeds a realistic event, captures landing, dashboard and six event tabs at 1440×900, 834×1112 and 390×844 in light and dark themes (36 images plus status and demo), and runs axe (WCAG 2 A/AA) on five pages; serious or critical violations fail the test. Last result (2026-12-02): screenshots reviewed, no serious or critical violations. Selected screenshots are in `docs/screenshots/`.
