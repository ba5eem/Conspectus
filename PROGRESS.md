# Progress

**Current milestone:** M1 (MVP). M0 complete.
**Next task:** M1 web UI (landing, login, dashboard, map), then the lifecycle demo, measurements and handoff.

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

## Disk

`docker system df` on 2026-12-01: 20 GB of images, mostly from other projects (untouched). Conspectus images: about 1 GB.

## Blockers

None.
