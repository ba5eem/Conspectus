# Handoff: S18 Prometheus and Grafana

Date: 2026-12-02 · Owner-selected · ADR [0025](adr/0025-prometheus-grafana.md)

## Using it

```bash
docker compose --profile monitoring up -d
```

- Grafana: <http://127.0.0.1:3030>, user `admin`, password `GRAFANA_ADMIN_PASSWORD` (dev default `conspectus-dev`). It opens on the **Conspectus overview** dashboard (screenshot: [grafana-overview.png](monitoring/grafana-overview.png)).
- Prometheus: <http://127.0.0.1:9090> (alerts at `/alerts`).
- The default `docker compose up` is unchanged. Metrics endpoints are always on but internal only.

## What's measured

Ingestion by protocol and result, HTTP rate, latency and errors by route pattern, device and dashboard connections, events by state, capacity, telemetry backlog, pending jobs, event DB size, provisioning and teardown times, lifecycle failures, container memory and CPU per component, host disk, process memory and event-loop delay. Counts and sizes only; no event identities or research data.

## Tests

- `tests/unit/metrics.test.ts`: text format, validation, zero-initialised series.
- `tests/integration/metrics.test.ts`: counters move with real ingestion, route-pattern labels, orchestrator lifecycle and container figures, Traefik metrics, no identities or values in any series, not reachable on the public port or through Traefik.
- `tests/monitoring/monitoring.test.ts` (CI step, profile up): targets up, rules healthy, Grafana datasource and dashboard, every panel query valid, no anonymous access.

## Limitations

- No Alertmanager: alerts aren't delivered anywhere yet (needs a receiver decision at deployment).
- Event workers aren't scraped, to keep per-event networks closed.
- In-process counters reset when a service restarts (Prometheus handles that).
- Grafana image is about 1.3 GB; running the profile costs about 300 MiB (dev Mac figures, not production).
- Dashboard appearance was reviewed from a screenshot, not asserted by a test.
