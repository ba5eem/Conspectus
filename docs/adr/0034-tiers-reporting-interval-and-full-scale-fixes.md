# ADR 0034: Product tiers, the 10-second reporting interval, and fixes at full free-tier scale

**Status:** accepted (S27 follow-up, 2026-12-02). Measurements are local (Docker Desktop on the dev Mac, 8 vCPU / 4 GB VM), not production numbers. Results: TESTING.md, "S27 follow-up".

## Context

The owner set the free beta's and the public demo's minimum reporting interval to 10 seconds per device, configurable per product tier, with faster reporting reserved for future paid tiers, and asked for storage and reservations to be re-derived from it. S27 had also left open questions: one unexplained 11-minute database stall, heavy Playback reads slowing ingestion, and map performance in a real browser. S27 tested history at 100k readings. A full free-tier event is 25 times larger, so this follow-up measured at that size.

## Decisions

### Tiers (`packages/shared/src/tiers.ts`, control migration 0011)

- Every event has a tier: `free` (default), `demo` (demo stacks), `internal` (operator-only, no minimum: tests, benchmarks, partners by arrangement). `professional` and `enterprise` exist so the code paths are ready, but they are **coming soon with no limits defined**: they can't be assigned and nothing is promised.
- Minimum interval per tier from config: `FREE_MIN_REPORT_INTERVAL_S` (default 10), `DEMO_MIN_REPORT_INTERVAL_S` (10), `INTERNAL_MIN_REPORT_INTERVAL_S` (0).
- Operators set an event's tier with `PUT /api/admin/events/:id/tier` (free or internal; audited). Owners can't.

### Enforcement by measurement time

- In the shared ingestion core, so REST, WebSocket, MQTT, LoRaWAN, the simulator and the demo all behave the same. A reading is refused when the same device already has a reading (stored, or earlier in the same batch) **less than 9 s away** (10% jitter tolerance), unless it has the same message id (then it is a duplicate, as before).
- Arrival speed doesn't matter: devices may buffer offline and upload properly spaced readings in batches at any time. The separate per-device upload cap (300 per 10 s) still applies to batches.
- Refused readings get `status: "rejected"`, `code: "reporting_interval"` and a message with the pricing link. They are kept in the bounded rejected log like other rejections. SDK clients treat them as permanent (not retried).
- Configured intervals below the tier minimum are refused with `tier_limit` and the pricing link: event creation, device creation and CSV, device edits, simulator runs. Defaults moved to 10 s (wizard, simulator UI and CLI, ESP32 example). The demo feed ticks every 10 s.
- One range read on `(device_id, measured_at)` per request. A first version used a per-reading `EXISTS`, which the planner turned into "read every reading of the device": 5 s per request on a full event. Found by the full-scale benchmark before release.

### Capacity and storage

- Reserved ingestion = live rate × 3 (minimum 100 per 10 s). For 100 devices at 10 s that is 300 per 10 s, the same budget as before (5 s × 1.5), with more room for devices catching up on buffered readings while the platform is full.
- Storage measured with a complete free-tier event (100 devices × 72 h × one reading per 10 s = **2.59 M readings**, 123-byte payloads): **1.72 GB** including indexes, about 655 bytes per reading. It fits the 4 GiB quota with 2.4× headroom, so readings average up to about 1.6 KB each (roughly 600-byte payloads, 20–30 numeric fields) before a full event reaches the quota.

### Pricing page (superseded by ADR 0042: there is no pricing; see `/free`)

`/pricing` (public, indexed): the free beta with its limits, and Professional and Enterprise marked **coming soon** with no prices or limits. Linked from the landing page, the dashboard limits line, the wizard, the Connect panel and every tier-limit refusal. No billing.

### Playback must not stall ingestion

Measured on the full event with 100 devices at 10 s, 5 dashboards and 5 researchers using Playback:

1. **Separate connection pools per event in the API**: `ingest` (3 connections; every device-facing path) and `read` (4; dashboards, Playback, exports, live snapshots). One shared 4-connection pool let slow reads hold every connection.
2. **At most one heavy Playback query (summary, tracks) per event at a time**; identical concurrent requests share one result; more than 10 waiting get 503 `history_busy` (retry). Disk pressure from Playback is then one scan per event, however many people open it.
3. **History summary** in one aggregate pass (median interval from each device's latest 500 readings). It used to exceed its 5 s limit on a full event, so **Playback couldn't open** (500). Now 0.9–1.8 s.
4. **Tracks** keep their sampling but get a 15 s limit (3–5 s on a full event; it is the one heavy request of opening Playback).
5. **The accepted-reading count** shown on every snapshot is kept in the API (incremented after each commit, re-read every 30 s, reset when preflight data is cleared) instead of `count(*)` over 2.6 M rows (~150 ms per snapshot).
6. **Inspector and device diagnostics** read each device's latest arrivals through a new `(device_id, received_at)` index (event migration 0013). Before, a device that had stopped reporting made Postgres scan the table backwards: **over 5 minutes** per request on a full event.

Rejected after measurement: a covering index of positions for index-only Playback reads (costs 170 MB per full event; index-only CPU was no better than one sequential pass, and its random probes were slow once the index didn't fit in the 256 MiB container). Time-bucket sampling for tracks (only about 15% cheaper).

### Live snapshots: at most one per second per event

The 200 ms debounce still sends an isolated change quickly, but under continuous traffic each event pushes at most one snapshot per second. In headless Chromium with 100 devices at the free-tier rate, about 3.5 full snapshots per second each re-rendered the dashboard and map. Live-update frame rate went from 20 to 36 fps (software WebGL), and long-task time fell by a third.

### The 11-minute stall (S27): diagnostics, timeouts and recovery

Not reproduced in three attempts: the exact original sequence, the same load, and network churn (detaching and re-attaching the API from the event network makes sockets fail immediately and the pool reconnects). Its 684 s duration matches Linux TCP keepalive detection of a silently dead connection (60 s + 9 × 75 s). Safeguards:

- TCP keepalive after 15 s on event pools, plus API-container sysctls (`tcp_keepalive_intvl` 10, `tcp_keepalive_probes` 3, `tcp_retries2` 8): a dead peer is detected in about a minute.
- A **pool watchdog**: every 15 s it runs `SELECT 1` through each recently used pool. Probes over 5 s are logged. If the ingest pool can't answer for 30 s (the read pool: 5 minutes, so long exports aren't cut) while a fresh connection to the same database works, the pool is logged as wedged, counted (`conspectus_event_db_pool_recycles`) and recycled. Pending queries fail fast, and the next request gets a new pool. It fired once in testing, during the ingest stall caused by the `EXISTS` defect above, and ingestion recovered.
- Separate ingest and read pools (above) remove the shared-pool starvation that is the most likely mechanism.

### Background jobs at full free-tier size: fixed in ADR 0035

_Superseded by [ADR 0035](0035-background-jobs-at-full-scale.md), which fixed this after the owner approved the scope check. Kept as found:_

Analytics, the PDF report and the complete archive fail on a full free-tier event (2.59 M readings). Analytics exceeds its 30 s per-query limit. With longer limits, each job alone pushed the event database past its 256 MiB memory limit: a backend was OOM-killed, Postgres reset every connection (including live ingestion) and the worker crashed on a postgres.js teardown bug (3.4.10, the latest 3.x). The original limits were kept: they fail quickly and cleanly instead. Streaming exports (JSONL, CSV, GeoJSON) work at full size. The jobs are verified to about 100k readings. Making them work at full size needs per-query memory work across analytics, report and archive (and Excel's 1,048,576-row sheet limit, the 512 MiB archive quota), estimated at 1–2 days. It is offered to the owner as a scope check, and the pricing page states the verified size.

## Consequences

- Faster-than-10 s devices on the free tier lose readings until they are reconfigured. The refusal says why and links to pricing. Existing test suites run their dense-data events on the internal tier.
- Snapshot updates under continuous traffic arrive up to about a second later than before.
- See TESTING.md for jobs (report, archive, analytics) at full free-tier scale.
