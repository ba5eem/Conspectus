# Requirements traceability (M0, M1)

Status: ✅ done and tested · 🟡 in progress · ⬜ not started. Tests are under `tests/`.

## M0: Docker foundation

| Requirement | Implementation | Test / evidence | Status |
|---|---|---|---|
| Monorepo layout | `apps/`, `services/`, `packages/`, `tests/` | repo tree | ✅ |
| Persistent docs | AGENTS, PRODUCT, ARCHITECTURE, ROADMAP, PROGRESS, SECURITY, TESTING, DEPLOYMENT, ADRs | files | ✅ |
| Compose stack: PostGIS, Redis, Mailpit | `compose.yaml`, `infrastructure/docker/postgis` | `integration/health.test.ts` | ✅ |
| Containerized install, migrate, test | `tools`, `migrate`, `test` services | CI | ✅ |
| CI skeleton + secret scan | `.github/workflows/ci.yml` (gitleaks, typecheck, tests) | PR checks | ✅ |
| Clean startup and shutdown | `docker compose up/down`, `scripts/cleanup.sh` | PROGRESS.md log | ✅ |

## M1: MVP

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Passwordless email-code sign-in | `apps/api/src/routes/auth.ts` | `integration/auth.test.ts` | ⬜ |
| 2 | Create/schedule events, admission control | `apps/api/src/routes/events.ts` | `integration/events.test.ts` | ⬜ |
| 3 | Isolated event stack provisioning | `services/orchestrator` | `integration/lifecycle.test.ts` | ⬜ |
| 4 | Custom schema + lat/lon mapping | `packages/shared/src/telemetry.ts`, schema routes | `unit/telemetry.test.ts`, lifecycle | ⬜ |
| 5 | Devices: manual, CSV, credentials, revocation | device routes | lifecycle | ⬜ |
| 6 | REST ingestion: durable, idempotent, dupes, out-of-order, batches | ingest route, event worker | lifecycle | ⬜ |
| 7 | Live MapLibre map + detail panel | `apps/web` | web build + API state test | ⬜ |
| 8 | Geofence enter/exit + threshold alert | event worker | lifecycle | ⬜ |
| 9 | JSONL + CSV export | export routes | lifecycle | ⬜ |
| 10 | Manual + automatic destruction, verified, receipt | orchestrator teardown | lifecycle (manual + auto expiry) | ⬜ |
| 11 | Simulator through the real pipeline | `services/simulator` | lifecycle (uses simulator) | ⬜ |
| 12 | Branded landing page | `apps/web` | `integration/health.test.ts` | ⬜ |
| 13 | Automated tests incl. cross-event isolation + lifecycle | `tests/` | `integration/isolation.test.ts` | ⬜ |
| 14 | Measured per-event memory, provision and teardown time | `scripts/measure.sh` | TESTING.md | ⬜ |
