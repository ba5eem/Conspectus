# Progress

**Current milestone:** S2 (WebSocket ingestion) complete. Waiting for the owner to choose the next stretch milestone.
**Next task:** none until the owner picks a stretch milestone. See `docs/HANDOFF-S2-WEBSOCKET.md`.

## Log

### 2026-12-01: M0 Docker foundation
- Docker 29.10 (arm64, 4 GB limit) verified. `gh` authenticated.
- Moved `SPEC.md` to `docs/SPEC.md`, the kickoff prompt to `docs/`, and the owner's deny-list to `.claude/settings.json`.
- Built our own multi-arch PostGIS image (upstream is amd64-only), ADR 0005.
- Compose stack: postgres (PostGIS), redis (Valkey 8, BSD-licensed Redis fork), mailpit, migrate, api, orchestrator; profiles `test`, `sim`, `tools`.
- Verified `up` (about 27 s cold, healthchecks green), test suite 6/6, `down` in about 1 s with no Conspectus containers left.
- Control plane idle at about 125 MiB.

### 2026-12-01: M1 backend (PR m1/backend)
- Auth (email codes via Mailpit), events with admission control, orchestrator (per-event PostGIS, worker, network, volume; leases; reconcile), event worker (normalization, geofence and threshold alerts), REST ingestion (commit-before-ack, idempotent), devices (manual and CSV, revoke, rotate), exports (JSONL, CSV), simulator, deletion receipts.
- `docker compose run --rm test`: 46/46 passing (unit, auth, admission, lifecycle, isolation, auto-expiry).
- Local measurements: provisioning about 5 s, teardown 0.6–3 s, event DB about 112 MiB, worker about 30 MiB.

### 2026-12-01: M1 web UI, e2e, demo, handoff (PR m1/web)
- Vite + React SPA: landing page, login, dashboard, event page (map, schema, devices, alerts and rules, data, settings), deletion receipt view.
- Fixed a MapLibre container CSS bug found during the manual browser check (the map had zero height).
- Playwright e2e (profile `e2e`): 3/3. Vitest: 48/48.
- Lifecycle demo with Docker resource snapshots: `docs/demo/m1-lifecycle-demo.md`.
- Verified that a recreated API container is re-attached to live event networks by reconcile.
- Handoff: `docs/HANDOFF-M1.md`.

### 2026-12-01: S1 MQTT ingestion (PR s1/mqtt-ingestion)
- Owner chose MQTT ingestion. Embedded Aedes broker in `api` (ADR 0008): slug and token auth, topic ACL, commit-before-PUBACK, ack-topic results, revocation sweep, TLS on 8883.
- Extracted `apps/api/src/ingest-core.ts`, shared by REST and MQTT.
- Simulator `--protocol mqtt`; UI Data tab shows MQTT connection details.
- Tests: 57/57 Vitest (9 new MQTT), 3/3 Playwright.

### 2026-12-01: S2 WebSocket ingestion (PR s2-websocket-ingestion)
- Owner chose WebSocket ingestion. `GET /api/v1/ingest/<slug>/ws` in `api` via @fastify/websocket (ADR 0009): header or first-frame token auth, JSON frames with `ref`, ack after commit, in-order per connection, revocation sweep, heartbeat.
- Reuses `ingest-core.ts`; simulator `--protocol ws` (Node's built-in WebSocket, first-frame auth); Data tab shows WebSocket details.
- Tests: 68/68 Vitest (11 new WebSocket), 3/3 Playwright. API about 61 MiB.

## Disk

`docker system df` on 2026-12-01 (end of M1): about 22 GB of images, mostly from other projects (untouched). Conspectus: app 331 MB, postgis 702 MB, e2e 2.8 GB (optional). Dangling Conspectus layers removed by label filter. No disk pressure.

## Blockers

None.
