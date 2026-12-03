# ADR 0033: Benchmark suite, provisioning time and capacity defaults

**Status:** accepted (S27, 2026-12-02). Measurements are from the dev Mac (Docker Desktop, 8 vCPU / 4 GB VM), **not** from a production server. Results are in TESTING.md ("S27 benchmarks").

## Context

SPEC §26 asks for containerized benchmarks of realistic workloads (100 devices at 1 s and 5 s, concurrent events, dashboard viewers, large histories, concurrent reports and exports, bursts, reconnect storms), for the cause of slow provisioning seen in local test runs (5–83 s, gap 3.7), and for conservative capacity defaults derived from measurements (gap 3.8).

## Decisions

### The suite

- **k6 2.4.0** in a `bench` Compose profile (capped at 1 CPU and 512 MiB so the load generator can't starve the stack). One script, `tests/performance/load.js`, with the workload chosen by `WORKLOAD`. Traffic goes through Traefik, like production.
- **A driver in the `test` image** (`tests/performance/driver.ts`) prepares events and devices through the public API, samples every Conspectus container's CPU and memory plus each event's queue depth every 2 s, times report, archive and analytics jobs, measures storage growth, and runs the provisioning trials. It uses the Docker socket only to read statistics and logs, and to start labelled stress containers for the provisioning trials.
- **`scripts/bench.sh`** runs everything: `sh scripts/bench.sh [workload …]`. Output goes to `artifacts/bench/<run>/` (git-ignored), with `results.json` and `results.md`.
- Workloads use an open (arrival-rate) model, so slow responses show up as latency and dropped iterations instead of silently reducing load.

### Provisioning time (gap 3.7)

The orchestrator now records per-phase timings in the `event.provisioned` audit entry, and the driver reads Docker health logs and container logs. Idle, provisioning took about 4.9 s:

| Phase | Before | Cause |
|---|---|---|
| PostgreSQL initdb + init | 0.75–0.8 s | real work |
| DB "healthy" | 2.0 s | 1 s health-check interval: readiness was noticed up to 1 s late |
| Worker "healthy" | 2.5 s | worker started only after the DB was healthy (Node start ~1.2 s, serial), then another 1 s health-check interval |

Changes: Docker's `StartInterval` (250 ms checks during a 120 s start period, 5 s afterwards); the worker container starts alongside the database and retries its connection (for up to 2 minutes); orchestrator health polling every 200 ms. Result on a quiet disk: **median 1.5–1.7 s** (from 4.9 s). In the final run, which came straight after the regression and browser suites, the idle median was 3.7 s (2.8–5.3 s), with initdb itself taking 1.9 s instead of 0.75 s. What remains is mostly disk work.

**Root cause of the 30–83 s outliers: disk I/O contention.** Trials under each kind of load (TESTING.md):

| Load during provisioning | Median (range) |
|---|---|
| none | 1.5–3.7 s across runs |
| 100 msg/s ingestion on another event | 1.4–3.8 s |
| 6 of 8 CPUs saturated | 2.1–3.5 s |
| all 8 CPUs saturated | 4.0–6.0 s (one 24 s outlier) |
| 2.2 GiB memory pressure | 1.7 s |
| **two fsync-heavy writers** | **37 s (24–53 s); initdb alone 17.7 s** |

`initdb` and the first checkpoint are fsync-bound, so anything else writing heavily to the same disk (Spotlight indexing, two test suites, a backup) multiplies provisioning time. Nothing in Conspectus can remove that, so it's documented: provisioning starts at the reservation's provisioning time, hours or days before the event, so a slow provision doesn't delay a researcher. Production should keep backups and other bulk writes away from provisioning times, or use a disk with independent IOPS. Test timeouts stay where they are; the cause is now known. Remaining queueing effect: the orchestrator provisions one event at a time, so the second of two simultaneous requests waits for the first.

### Defects found by the benchmarks, and fixed

1. **Playback failed for large fleets.** The Playback tab asks for 3000 points per device; with 100 devices that exceeds the 60,000-point response budget, so `/history/tracks` ran the whole query and then answered 413. It now samples per device so the total always fits (`trackPointBudget`, unit-tested).
2. **Event database backends were OOM-killed** while a report, an archive and three export downloads ran at once on 100k messages. That reset every connection (Postgres crash recovery) and crashed the worker. Per-backend measurement found the analytics coverage hull (`ST_ConvexHull(ST_Collect(every point))`) at about +70 MiB per 100k positions. It is now the hull of per-device hulls with sorted grouping (+13 MiB, identical result). Parallel query workers are off (`max_parallel_workers_per_gather=0`; one CPU per database), and the database limit is 256 MiB (was 192).
3. **The event worker was OOM-killed** (exit 137) building a PDF report or an archive for 100 devices and 100k messages, each above 128 MiB on its own. The S8 measurement used 10 devices. The worker limit is now 256 MiB (measured peak 170–204 MiB across two runs with report, archive and analytics requested together), and a report waits while an archive is being built, so the two never overlap.

### Capacity defaults (gap 3.8)

All unchanged except the container memory limits above; each is now backed by a measurement (TESTING.md):

| Setting | Default | Evidence |
|---|---|---|
| Concurrent events | 2 | Two events at 100 msg/s each: whole stack about 0.6 cores median and under 800 MiB; ingest p95 3–5 ms. Worst case at the new limits: 2 × 512 MiB per event + about 1 GiB of control-plane limits, about 2 GiB of the 4 GB target. |
| Devices per event | 100 | 100 devices at 1 s: ingest p95 about 3 ms, nothing refused. |
| Event ingestion cap | 3000 / 10 s | At the cap (about 295 msg/s sustained for 6 minutes) the worker kept the queue drained. |
| Device cap | 300 / 10 s | Not reached by any realistic workload; protects the event cap from one device. |
| Live dashboards per event | 20 | 20 viewers at 100 msg/s: update latency p95 about 0.2 s. |
| Event storage quota | 4 GiB (provisional, now justified) | About 1 KB per stored message (payload, original text and indexes), so about 4 million messages per event: 100 devices at 1 s for about 11 hours, or at 5 s for about 2.3 days. A full 72-hour event at 5 s (5.2 million messages) does **not** fit. With two events the volumes can reach 8 GiB, which suits a VM with a 30 GB data disk. Raising the quota is a disk-size decision for the owner at deployment. |
| Event DB / worker memory | 256 / 256 MiB | Peaks: DB anonymous memory about 150 MiB under the heaviest workload (the rest of its usage is reclaimable page cache); worker 170–204 MiB (about 20% headroom; watch it if reports grow). |
| Event DB / worker CPU | 1 / 0.5 CPU | Heavy history reads saturate the database's one CPU (see limitations). This is deliberate isolation: one event's analysis can't take the other event's CPU. |

## Limitations and open issues

Updated by [ADR 0034](0034-tiers-reporting-interval-and-full-scale-fixes.md) (S27 follow-up): the free tier is now limited to one reading per device every 10 s, Playback no longer slows ingestion, the stall has safeguards, and browser map performance is measured. The items below are kept as they were found.


- **Not production numbers.** Docker Desktop on Apple Silicon (linuxkit VM, virtualised disk). The production server is about 2 vCPU / 4 GB on Azure; this VM had 8 vCPU, so CPU contention is reported in cores used, not as a 2-vCPU simulation.
- **Heavy playback reads on a large event slow its ingestion.** With 100k stored messages and 10 users continuously reloading history, the event database's single CPU saturates: ingest p50 goes from about 2 ms to about a second, but nothing is lost. Real use (one researcher plus a few observers opening Playback occasionally) is far lighter. Options if it matters in practice: a summary cache, or 2 CPUs for the event database.
- **One unexplained stall.** In one smoke run (1 of 3 history runs; none in 15+ other workload runs, the final full run or targeted reproduction), every request to one event's database hung for about 11 minutes while the database itself was idle, then recovered. The duration matches TCP keepalive detection of a silently dead connection. Not reproduced, so the cause is unconfirmed. If it recurs: a client-side query timeout in the API's event pools.
- The reconnect storm (100 devices × 60 buffered readings) exceeds the 3000 / 10 s cap by design: clients get rate-limit replies and retry with jitter, and all data arrives. Time to deliver a device's whole buffer varies between runs with how retries line up with the 10 s windows: p50 0.6–3.6 s, p95 1.9–17 s, worst 18 s.
