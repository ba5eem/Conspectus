# M1 handoff (MVP)

> Update 2026-12-01: stretch milestones **S1 MQTT ingestion** ([handoff](HANDOFF-S1-MQTT.md)), **S2 WebSocket ingestion** ([handoff](HANDOFF-S2-WEBSOCKET.md)), **S3 live dashboard push** ([handoff](HANDOFF-S3-LIVE-PUSH.md)) and **S4 Traefik routing and TLS** ([handoff](HANDOFF-S4-TRAEFIK-TLS.md)) are complete.

Date: 2026-12-01 · Scope: spec §0.1 milestones M0 and M1 · Everything below was verified locally on the dev Mac (Apple Silicon, Docker Desktop at 4 GB) and in GitHub Actions CI unless marked otherwise.

## 1. What works (verified)

| # | M1 capability | Where |
|---|---|---|
| 1 | Passwordless email-code sign-in (Mailpit locally): hashed, single use, 10 min expiry, 5-attempt lockout, rate limits, HttpOnly session cookie | `apps/api/src/routes/auth.ts` |
| 2 | Event scheduling with admission control: max 2 overlapping events (`MAX_CONCURRENT_EVENTS`), reserved slugs, timezone, preflight ≤ 7 days, 48 h post-event window | `routes/events.ts` |
| 3 | Real isolated event stack per event: dedicated PostGIS container, worker, internal network, volume and random credentials | `services/orchestrator` |
| 4 | Custom telemetry schema (types, units, ranges, enums, warnings), semantic mapping of lat/lon (and altitude, battery, speed, heading, signal), versioned | `packages/shared/src/telemetry.ts` |
| 5 | Devices: manual and CSV registration, one-time tokens, revoke, rotate | `routes/research.ts` |
| 6 | REST ingestion: commit-before-ack, idempotent on (device, message_id), duplicate reporting, batches ≤ 500, out-of-order safe, event-window checks, bounded rejected store | `routes/ingest.ts`, ADR 0003 |
| 7 | Live MapLibre map (OpenFreeMap): devices (telemetry or manual location), geofences, click-to-draw polygons, device detail panel, alert feed; polling every 2 s | `apps/web` |
| 8 | Polygon geofence enter/exit alerts (PostGIS `ST_Contains`) and threshold alerts with edge detection | `services/event-worker` |
| 9 | Exports streamed, never stored: raw JSONL (envelope + original payload) and CSV (schema columns + `extra_json`) | `routes/research.ts` |
| 10 | Destruction on request (type the slug to confirm) and automatically at expiry, with verified removal and a deletion receipt; reconciliation removes orphans; destroyed is terminal | `lifecycle.ts`, `infra.ts` |
| 11 | Containerized simulator through the real pipeline: duplicates, out-of-order, offline buffering, retry with backoff | `services/simulator` |
| 12 | Branded landing page | `apps/web/src/pages/Landing.tsx` |
| 13 | Automated tests: 48 Vitest tests and 3 Playwright tests, including cross-event isolation and a full Docker lifecycle | `tests/`, TESTING.md |
| 14 | Measured per-event memory and provisioning/teardown time | TESTING.md |

Evidence of the full lifecycle with `docker ps` / `network ls` / `volume ls` before, during and after: [docs/demo/m1-lifecycle-demo.md](demo/m1-lifecycle-demo.md). Screenshots: [landing](screenshots/landing.jpg), [dashboard](screenshots/dashboard.jpg), [live map](screenshots/event-map.jpg).

## 2. Run it locally

Needs Docker with Compose v2 and Git. No other host software.

```bash
docker compose up --build -d          # first build takes a few minutes; then ~30 s
open http://conspectus.localhost:8080 # app
open http://localhost:8025            # Mailpit: sign-in codes arrive here
```

Development sign-in: enter any email address and copy the 6-digit code from Mailpit. Environment: no `.env` is needed for development; `.env.example` lists the overrides. Production must set `CONSPECTUS_MASTER_KEY`, `POSTGRES_PASSWORD` and SMTP settings, and `DEV_FAST_LIFECYCLE=false`.

Try it: schedule an event with preflight starting now. It provisions within seconds. Apply the schema's "drone template", register devices (download the token JSON), then:

```bash
docker compose --profile sim run --rm -v "$PWD/tokens.json:/tokens.json:ro" simulator --event <slug> --devices /tokens.json --live
```

Or run everything scripted: `docker compose run --rm test node scripts/demo-lifecycle.ts up`.

Tests:

```bash
docker compose run --rm test                 # 48 tests (~95 s)
docker compose --profile e2e run --rm e2e    # 3 browser tests (~2.8 GB image)
```

## 3. Architecture in brief

See [ARCHITECTURE.md](../ARCHITECTURE.md) and the ADRs.

- **Control plane:** `api` (Fastify, also serves the SPA), `orchestrator`, `postgres` (control DB), `valkey` (Redis-compatible), `mailpit`. About 125 MiB idle and about 270 MiB under test load.
- **Per event:** `cx-ev-<id>-db` (PostGIS, 192 MiB limit), `cx-ev-<id>-worker` (128 MiB limit, read-only, non-root, no capabilities), `cx-ev-<id>-net` (internal: no egress), `cx-ev-<id>-data` volume.
- **How services talk:** the API writes intent to the control DB and publishes a Redis wake-up. The orchestrator (the only holder of the Docker socket) reconciles with compare-and-set state transitions plus leases, so it survives restarts and duplicate runs. The API is attached to each live event network and uses that event's own credentials. Workers can reach only their own DB.
- **Durable ingestion:** the device token is checked against the event DB, then the payload is validated against the schema and inserted in one transaction with `ON CONFLICT DO NOTHING`. The response is sent after commit. The worker processes the outbox asynchronously, ordered by measurement time.
- **Data isolation:** separate DB processes, volumes, credentials and networks per event. Research config (schema, devices, geofences, rules, alerts) lives in the event DB and dies with it.
- **Deletion:** detach the API, remove the worker, DB container, volume and network, verify each returns 404, purge Redis keys, erase the encrypted credentials, then issue the receipt.

### Decisions I made (ADRs)

- [0001](adr/0001-docker-only.md) Docker-only
- [0002](adr/0002-event-isolation-and-orchestration.md) DB-driven orchestrator with leases
- [0003](adr/0003-durable-rest-ingestion.md) Commit-before-ack
- [0004](adr/0004-lean-frontend.md) **Vite + React SPA served by the API instead of Next.js** (saves about 300+ MB of RAM)
- [0005](adr/0005-runtime-and-images.md) Node 24 type stripping, one app image, **own multi-arch PostGIS image** (upstream is amd64-only)
- [0006](adr/0006-m1-routing-and-live-updates.md) **Path-based URLs and polling for M1** (Traefik subdomains and WebSockets moved to stretch)
- [0007](adr/0007-capacity-dedicated-containers-confirmed.md) Measurements confirm dedicated containers fit, so no fallback
- Also: **Valkey 8 instead of Redis 7.4** (Redis 7.4 is under the RSAL/SSPL licenses; Valkey is BSD and drop-in compatible).

## 4. Test, benchmark and security results

- Vitest: **48/48 passing** locally and in CI. Playwright: **3/3 passing** locally and in CI.
- Benchmarks (local Mac, not production): provisioning 3.8–6.8 s, teardown 0.3–2.9 s, about 145 MiB per event. See TESTING.md.
- Security checks covered by tests: the orchestration boundary (allowlisted images; no privileged mode, host mounts, host network or extra capabilities), cross-user 404s on every event route including exports, cross-event token rejection, no network path from event A's worker to event B's DB or the control-plane DB, auth lockout and rate limits, and gitleaks in CI.

## 5. Known limitations and open items

- **No production deployment, TLS or Traefik yet** (stretch). The app is served on `127.0.0.1:8080` over plain HTTP in development.
- The live map polls instead of using WebSockets (ADR 0006).
- Only the owner role exists. No collaborators, public events, IP allowlists or admin dashboard (stretch).
- The event DB password reaches its containers through environment variables. It's visible to anyone with Docker-socket access, which is already root-equivalent.
- The app image includes dev dependencies (331 MB). A slim production stage is still to do.
- Recovery after an orchestrator crash mid-provision relies on the 3-minute lease expiry and isn't covered by an automated test.
- Rejected-payload retention is a bounded count (1000 per event), not time-based.
- The e2e image is 2.8 GB. It's built only on demand (`--profile e2e`).
- Integration examples for Python, ESP32 and similar devices aren't written yet. Only cURL appears in the UI, plus the simulator.

## 6. External credentials and dependencies needed later

Only at production deployment (stretch): delegation of `conspectus.cyclebyte.dev` to an Azure DNS zone and a zone-scoped identity for DNS-01 (hosting moved to Azure, SPEC §0.11), plus production SMTP credentials. Nothing else is required. OpenFreeMap tiles need no key.

## 7. Recommended production quotas (initial)

`MAX_CONCURRENT_EVENTS=2`. Keep the per-event limits as they are (DB 192 MiB, 1 CPU, 100 PIDs; worker 128 MiB, 0.5 CPU, 64 PIDs) and re-measure on the amd64 VM.

## 8. Manual acceptance checklist

1. `docker compose up --build -d`, open the app, sign in with a Mailpit code.
2. Schedule an event that starts within the next hour; watch it go from scheduled to provisioning to preflight/active; check `docker ps` for `cx-ev-*`.
3. Schema tab, then "Use drone template", then save. Devices tab: register 2 devices via CSV and download the tokens.
4. Run the simulator with `--live`; watch devices move on the Map tab and open a device.
5. Draw a geofence on the map and add a rule `temperature > 28`; confirm alerts appear.
6. Data tab: download the JSONL and CSV.
7. Settings tab: type the slug and destroy. Check the receipt and that `docker ps -a | grep cx-ev` is empty.
