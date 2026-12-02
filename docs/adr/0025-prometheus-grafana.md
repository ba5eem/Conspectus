# ADR 0025: Prometheus and Grafana monitoring (optional profile)

Status: accepted (2026-12-02)

## Context
The owner picked "Prometheus and Grafana" from the stretch list. Spec §0.3 requires heavy tools to sit behind optional Compose profiles. The spec also asks for monitoring "appropriate for a small server": the production target is 2 vCPU / 4 GB with 2 concurrent events. The admin dashboard (ADR 0019) already shows a live snapshot. What's missing is history, trends and alert rules.

## Decision
- **Metrics endpoints, always on, internal only.**
  - API: a separate listener on `:9464/metrics` (`METRICS_PORT`, `0` disables). It's not the public port, Traefik has no route to it, and it isn't published.
  - Orchestrator: `:3001/metrics` on its existing internal server.
  - Traefik: built-in Prometheus metrics on the internal `ping` entrypoint (`:8082`), never published.
  - The endpoints are unauthenticated and reachable only on the `control` network, the same trust boundary as `/healthz`.
- **No metrics library.** `packages/shared/src/metrics.ts` is about 150 lines covering counters, gauges with scrape-time collectors and histograms in text format 0.0.4. It adds no dependency and stays small enough to audit.
- **What is measured:**
  - **API:**
    - HTTP requests and latency by route pattern and status class
    - ingested messages by protocol (rest, ws, mqtt, lorawan, demo) and result (accepted, rejected, duplicate)
    - MQTT, WebSocket and live-dashboard connections
    - events by state and kind, capacity and capacity in use, maintenance flag
    - telemetry backlog, pending jobs, event DB size and unreachable event DBs, summed over live events with a 10 s cache
    - process memory and event-loop delay
  - **Orchestrator:** provisioning and teardown histograms, lifecycle operations by outcome, tick failures, container memory, CPU and count per component (from the existing read-only Docker snapshot), host disk and memory.
- **Privacy rule for labels.** Only route patterns, protocols, results, lifecycle states and component names are used as labels. Slugs, event IDs, emails, device IDs, client IPs and payload values never appear. Per-event figures are summed, and event containers are labelled `event-db` / `event-worker`. An integration test scans scrapes for the test event's slug, ID, owner email, device ID and a telemetry value.
- **Event workers are not scraped.** They sit on internal per-event networks with no egress. Joining Prometheus to those networks would break isolation (ADR 0002). Their effect shows through backlog, jobs and per-component container figures.
- **`monitoring` profile:**
  - `prom/prometheus:v3.16.0`: 15 s scrapes, 7 d / 512 MB retention, 8 alert rules.
  - `grafana/grafana:13.2.7`: provisioned datasource and a read-only "Conspectus overview" dashboard.
  - Both use loopback-only ports (9090, 3030), read-only root filesystems, all capabilities dropped and memory/PID limits.
  - Grafana has no anonymous access and no sign-up, and telemetry, update checks, news and plugin preinstall are off. Its alerting engine and Live are disabled because the alert rules live in Prometheus.
- **No Alertmanager.** Firing alerts show in Prometheus and on the dashboard. Delivery (email or chat) needs a decision about receivers and credentials, which belongs to the production-deployment milestone.

## Consequences
- **Measured idle footprint on the dev Mac (not production numbers):**
  - Prometheus about 67 MiB.
  - Grafana about 230–245 MiB with `GOMEMLIMIT=200MiB`; without it, Grafana 13 grows to its cgroup limit.
  - The default stack is unchanged.
  - On the 4 GB production server, running the profile permanently costs about 300 MiB. Run it on demand, or accept the cost with 2 events.
- **Images and disk:** the Grafana image is about 1.3 GB on disk. The `-slim` variant (about 300 MB) doesn't include the Prometheus datasource plugin. Downloading the plugin at startup would add a network dependency, so it was rejected.
- **Grafana 13 drops panels that follow an expanded classic row,** so the dashboard has no row panels.
- **In-process counters reset when a service restarts.** Prometheus `rate()`/`increase()` handle resets. Unlabelled histograms and the lifecycle and ingestion counters are pre-created at zero, so the first event after a restart is counted.
- **The production Traefik example also exposes metrics on its internal ping entrypoint.** Production use of the profile, Grafana behind TLS, and alert delivery are part of the deployment milestone.
