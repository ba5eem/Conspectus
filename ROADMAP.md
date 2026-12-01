# Roadmap

Source: `docs/SPEC.md` §0.1. A later milestone doesn't start until the current one is validated.

## M0: Docker foundation

Monorepo, persistent docs, Compose stack (PostGIS, Redis, Mailpit), containerized install, migrate and test commands, CI skeleton, clean startup and shutdown verified.

## M1: MVP

1. Passwordless email-code sign-in (Mailpit locally)
2. Create and schedule events, with admission control (max 2 overlapping, configurable)
3. Orchestrator provisions an isolated event stack: dedicated PostGIS container, worker, network, volume and credentials
4. Custom telemetry schema with lat/lon semantic mapping
5. Devices: manual and CSV registration, per-device credentials, revocation
6. HTTPS REST ingestion: durable ack, idempotency, duplicates, out-of-order, batches
7. Live MapLibre map (OpenFreeMap) with a device detail panel
8. Polygon geofence enter/exit alerts, plus a threshold alert on a telemetry field
9. JSONL (raw payload + envelope) and CSV export
10. Manual and automatic destruction with verified resource removal and a deletion receipt
11. Containerized simulator driving the real ingestion pipeline
12. Basic branded landing page
13. Automated tests for everything, including cross-event isolation and a full lifecycle test
14. Measured per-event memory, provisioning time and teardown time in TESTING.md

M1 deliberate simplifications (see ADRs): path-based event URLs instead of subdomains (Traefik routing is stretch), live map refreshed by polling instead of WebSockets, owner-only roles.

## Stretch (owner picks the order)

MQTT and WebSocket ingestion; LoRaWAN adapters; historical playback; analytics; PDF reports; Excel, GeoJSON and Parquet exports and the full archive; event templates; public demo; PWA; admin dashboard; status page; feedback; IP allowlists; collaborator roles; Traefik subdomain routing and TLS; Prometheus and Grafana; k6 suite; Terraform; Ansible; production deployment.
