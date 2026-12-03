# Requirements compliance audit

**Audit date:** 2026-12-02 (S19). **Audited commit:** `b78830d` (main after S18).
**Method:** every requirement in `docs/SPEC.md` (original §1–§30 plus owner decisions §0.1–§0.11) was checked against the source code and tests, not against ROADMAP, PROGRESS or handoff claims. Where a claim could only be confirmed by running code, the evidence column says which test exercises it. This file is the traceable checklist: when a requirement changes status, update its row and the summary.

## Status legend

| Code | Meaning |
|---|---|
| ✅ | Implemented and validated (automated test exercises it) |
| 🟢 | Implemented, insufficiently validated (code exists; no test, or test only of part) |
| 🟡 | Partially implemented |
| ⬜ | Missing |
| ⛔ | Blocked by an external dependency (credentials, hardware, a real server) |
| ⊘ | Excluded or superseded by an owner decision (cited) |

Milestone column: where the outstanding work is scheduled (see ROADMAP.md). "—" means nothing outstanding.

## Summary

The concise, reviewable version of this audit is [GAP-ANALYSIS.md](GAP-ANALYSIS.md). This file holds the row-by-row evidence behind it.

The headline finding: S1–S18 delivered the owner-selected stretch features well (each with tests), but the original specification is much larger than the roadmap that was built. The largest gaps are the alert engine (§14), capacity scheduling (§20), map tooling (§13), device onboarding and SDKs (§10, §12), the researcher-facing simulator (§19), benchmarking (§26), deployment automation (§27) and the portfolio packaging (§25). Several free-beta limits in §4 are displayed nowhere and not enforced on the server.

### Defects found by the audit (not just missing features)

D9 (found in S20): Traefik's 96 MiB memory limit left it at ~80 MiB idle and its health check timed out (GC pressure), blocking `docker compose run test`. ✅ Fixed in S20: 160 MiB with `GOMEMLIMIT=120MiB`.


| ID | Defect | Spec | Evidence | Fix milestone |
|---|---|---|---|---|
| D1 | ✅ fixed in S20. Live operation could last 31 days; the free beta allows 3 | §4 | `MAX_EVENT_DURATION_SECONDS = 31 d` in `packages/shared/src/lifecycle.ts`; `routes/events.ts` | S20 |
| D2 | ✅ fixed in S20. No 100-device limit per event (manual, CSV, LoRaWAN) | §4 | `routes/research.ts` `insertDevice` has no count check; CSV allows 1000 rows; `expectedDevices` max 10 000 | S20 |
| D3 | ✅ fixed in S20. One provisioned event per account is not enforced by default (`eventsPerOwner` defaults to 0 = unlimited) | §4 | `DEFAULT_PLATFORM_SETTINGS` in `packages/shared/src/platform.ts` | S20 |
| D4 | ✅ basic limits in S20 (adaptive in S25). No per-device or per-event ingestion rate limit (only body size and batch caps) | §9, §20 | `routes/ingest.ts`, `ingest-core.ts`; `rateLimit` used only by auth and demo | S20 |
| D5 | ✅ fixed in S21. Alert-rule enable/disable exists in the schema (`active`) but no API or UI toggles it | §14 | `alert_rules.active`; no PATCH route in `routes/research.ts` | S21 |
| D6 | ✅ fixed in S21. Delayed (late) telemetry can raise geofence and threshold alerts as if current | §14 | `processor.ts` evaluates rules for in-order messages regardless of `received_at − measured_at` | S21 |
| D7 | ✅ fixed in S21. `online` is a fixed 5-minute rule; the spec asks for configurable expected reporting intervals | §10 | `loadState` in `routes/research.ts` | S21 |
| D8 | Orchestrator lifecycle tests are slow/flaky under host load (provisioning 5–83 s); never root-caused | §26 | Root-caused in S27: disk I/O contention (two fsync writers: 24–53 s, initdb 17.7 s); health-poll latency and serial worker start fixed, 4.9 s → 1.5–3.7 s (ADR 0033) | ✅ S27 |

## §0 Owner decisions

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §0.1 | Milestones; scope-check rule; stop after each milestone | ✅ | Followed through S18. The remaining scope below awaits owner authorization (2026-12-02). | — |
| §0.2 | Dedicated PostGIS container per event, 2 concurrent on 2 vCPU/4 GB, small DB tuning | ✅ | `services/orchestrator/src/specs.ts`; ADR 0007; `tests/unit/specs.test.ts`, `integration/lifecycle.test.ts` | — |
| §0.3 | Lean default profile; heavy tools behind profiles; label-scoped cleanup | ✅ | `compose.yaml` profiles `e2e`, `sim`, `monitoring`, `tools`; `scripts/cleanup.sh` | — |
| §0.4 | One public monorepo, Apache-2.0, NOTICE, third-party inventory, gitleaks; SDK/simulator/examples as extractable folders; no extra GitHub repos | 🟡 | LICENSE, NOTICE, THIRD_PARTY_LICENSES.md, gitleaks in CI exist. Simulator is self-contained. No `sdk/` or `examples/` folders yet. Preparing the five §25 packages as local folders (no new GitHub repos) is compatible with §0.4. | S22, S30 |
| §0.5 | Branch per feature, PR, squash-merge on green | ✅ | git history (#1–#21) | — |
| §0.6 | Domains, reserved slugs, local `conspectus.localhost` | ✅ | `RESERVED_SLUGS` in `packages/shared/src/config.ts`; `tests/unit/hosts.test.ts`, `integration/routing.test.ts` | — |
| §0.7 | Terraform plan-only, Ansible for an existing VM, never applied | ✅ | `infrastructure/terraform` (fmt + validate), `infrastructure/ansible` (syntax check), `scripts/infra-validate.sh`; never planned or applied (ADR 0037) | S29 |
| §0.8 | Economical usage, small commits | ✅ | process | — |
| §0.9 | No gstack; Playwright in Docker for visual review | ✅ | `tests/e2e`, `e2e` profile | — |
| §0.10 | Ask for keys only when needed; satellite/terrain shown as unavailable until configured | 🟡 | No satellite/terrain layers exist at all yet, so nothing is shown as unavailable | S24 |
| §0.11 | Azure hosting (VM, Azure DNS, DNS-01, Terraform for Azure) | ✅ | Terraform (VM, NSG, DNS zone, managed identity with DNS Zone Contributor), production Traefik with azuredns, runbook DEPLOYMENT.md; real Azure needs the owner (⛔ 3.9) | S29 |

## §2 Docker-only architecture and §7 infrastructure

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §2 | All runtimes, installs, builds, migrations, tests in containers | ✅ | `Dockerfile`, `compose.yaml` services `tools`, `migrate`, `test`, `e2e`; ADR 0001 | — |
| §2 | No host Node/npm/Postgres/Redis etc. | ✅ | AGENTS.md; CI runs only Docker. A root `node_modules/` exists on the host from the `tools` volume mount (git-ignored, produced by a container, not a host install) | — |
| §2 | Multi-stage Dockerfiles, slim images, non-root, health checks | ✅ | `Dockerfile` (multi-stage, node:24-slim, non-root), compose healthchecks | — |
| §2 | Local dev: one command up, logs, test, down, cleanup | ✅ | AGENTS.md commands; `integration/health.test.ts` | — |
| §2 | Production compose file | ✅ | `compose.production.yaml`, invariants in `scripts/check-production-compose.ts`, local boot `scripts/production-smoke.sh` | S29 |
| §2 | Event environments as containers with labels, limits, networks, volumes | ✅ | `services/orchestrator/src/infra.ts`, `specs.ts`; lifecycle test checks labels and removal | — |
| §2 | Docker socket only in orchestrator; no user-controlled images/mounts/commands | ✅ | `compose.yaml` (socket in `orchestrator` and `test` only); image allowlist in config; `unit/specs.test.ts` | — |
| §2 | Cleanup safety: labelled resources only, never global prune | ✅ | `scripts/cleanup.sh`, orchestrator reconcile filters by label | — |
| §2 | Socket proxy / least-privilege daemon access | ✅ | Evaluated in ADR 0036: generic socket proxies can't filter create bodies, so not adopted; validating proxy, authz plugin and rootless Docker recorded as options; mitigations listed | S28 |
| §7 | Persistent control plane separate from event environments | ✅ | `control-db` volume vs per-event volumes; ADR 0002 | — |
| §7 | Dedicated DB, storage, worker, credentials, network, quotas per event | ✅ | `specs.ts`; `integration/isolation.test.ts` | — |
| §7 | Resource quotas per event container (CPU, memory, PIDs) | ✅ | `specs.ts` limits; `unit/specs.test.ts` | — |
| §7 | Storage quota per event (application-level) | 🟡 | Archive quota (512 MiB) and rejected-payload cap only; no per-event telemetry storage quota | S25 |
| §7 | Benchmark isolated-environment overhead | ✅ | k6 suite (S27): per-event DB and worker CPU/memory under every workload (TESTING.md, ADR 0033) | — |
| §7 | Future multi-server/Kubernetes migration without rewrite | 🟢 | Orchestrator abstraction (`infra.ts`) is Docker-specific but isolated; documented in ARCHITECTURE.md | S30 (doc) |
| §7 | Shared stateless services not duplicated per event | ✅ | API, web, broker, proxy are shared | — |
| §7 | No Kubernetes | ⊘ | §7, §29 | — |
| §7 | Limit new events instead of buying infrastructure | ✅ | Admission control in `routes/events.ts`; `integration/events.test.ts` | — |

## §4 Product offering and §8 event lifecycle

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §4 | Anyone may register (no domain restriction) | ✅ | `routes/auth.ts`; `integration/auth.test.ts` | — |
| §4 | ≤ 100 devices per event, enforced server-side | ✅ | `BETA_MAX_DEVICES_PER_EVENT` (100 active), checked under a lock in `routes/research.ts` and at event creation; `tests/integration/beta-limits.test.ts` (S20) | — |
| §4 | ≤ 7 days preflight | ✅ | `MAX_PREFLIGHT_SECONDS`, `preflightDays ≤ 7` in `routes/events.ts`; events.test | — |
| §4 | ≤ 3 days live operation | ✅ | `BETA_MAX_LIVE_HOURS` (72) in `routes/events.ts`; `tests/integration/beta-limits.test.ts` (S20) | — |
| §4 | ≤ 48 h post-event | ✅ | `postEventSeconds ≤ DEFAULT_POST_EVENT_SECONDS` | — |
| §4 | One provisioned event per account at a time | ✅ | Overlapping lifecycle windows per account refused (`BETA_EVENTS_PER_ACCOUNT`=1), later reservations allowed (ADR 0026); `tests/integration/beta-limits.test.ts` (S20) | — |
| §4 | Limits displayed to users | ✅ | `limits` in `GET /api/events`; dashboard beta-limits note (S20) | — |
| §4 | Future commercial offerings shown as coming soon | ⬜ | Landing page has none | S26 |
| §4 | No payments | ⊘ | §4, §29 | — |
| §8 | Persistent state machine with the 9 states | ✅ | `packages/shared/src/lifecycle.ts`, `services/orchestrator/src/lifecycle.ts`; lifecycle.test | — |
| §8 | Idempotent, retryable, duplicate-protected provisioning and destruction (leases) | ✅ | orchestrator leases and reconcile; lifecycle.test | — |
| §8 | Survives restarts; interrupted provisioning/destruction recovered | ✅ | `lease_owner` + `releaseOwnLeases()` (ADR 0026); `tests/integration/beta-limits.test.ts` kills the orchestrator mid-provisioning and mid-destruction (S20) | — |
| §8 | Guided onboarding wizard (name, description, slug, timezone, dates, preflight, privacy, collaborators, devices, frequency, schema, map, reservation) | ✅ | 6-step `CreateWizard` (basics, schedule with live capacity check, devices and schema preset, map picker, visibility and collaborators, review); Playwright wizard test (S23, ADR 0029) | — |
| §8 | Unique event URL, wildcard DNS, automated TLS, configurable domain, local equivalent | ✅ | `hosts.ts`, Traefik; routing.test | — |
| §8 | UTC storage, local display | ✅ | timestamptz everywhere; timezone on event; report axes in event zone | — |
| §8 | Preflight: connect, validate credentials, test telemetry, configure, simulate, inspect | ✅ | Connect panel, ping, diagnostics (S22); dashboard simulator; inspector (S23, ADR 0029) | — |
| §8 | Clear preflight test telemetry; cannot affect research data | ✅ | `POST /api/events/:id/preflight/clear` deletes `is_test` rows and pre-start derived state only; Settings panel; `tests/integration/beta-limits.test.ts` (S20) | — |
| §8 | Test data distinguished from research data | ✅ | `is_test`; "Include preflight test data" toggles in Playback/Analytics/Reports; history.test | — |
| §8 | Capacity and storage limits during preflight | ✅ | Rate tiers and the storage quota apply from preflight (S25, ADR 0031) | — |
| §8 | Modify devices, groups, schema, geofences, rules while active | ✅ | All write routes work in live states; schema versioning | — |
| §8 | Post-event: playback, analytics, reports, export for 48 h | ✅ | Live states include `post_event`; tests run in post-event | — |
| §8 | Reject measurements outside window; accept late buffered measurements from the active period | ✅ | `ingest-core.ts` window checks; lifecycle.test "window" | — |
| §8 | Regenerate reports/exports after late arrivals | 🟢 | Reports and archives are generated on request from current data, so regeneration includes late data; not tested explicitly | S20 |
| §8 | Expiration time and remaining export window displayed | ✅ | Live countdown (`Countdown` in `EventPage.tsx`) for each phase, including the remaining export window (S20) | — |
| §8 | Destruction steps (revoke, stop, remove containers/DB/volume/network, exports, queues, routing) | ✅ | `lifecycle.ts` teardown; lifecycle.test verifies Docker resources removed | — |
| §8 | Reconciliation of orphaned resources | ✅ | `reconcile()`; lifecycle.test | — |
| §8 | Deletion receipt that reflects completed operations | ✅ | `deletion_receipts`; lifecycle.test | — |
| §8 | Independently verifiable receipt | ✅ | Ed25519-signed receipts (`packages/shared/src/receipt.ts`), `/api/receipts/public-key`, docs/deletion-receipts.md; `tests/integration/beta-limits.test.ts` verifies offline and detects tampering (S20) | — |
| §8 | Address logs, backups, snapshots, caches, keys; no forensic claims | ✅ | THREAT-MODEL §5, docs/BACKUPS.md (control plane only; snapshot caveat), docs/SECRETS.md | S28, S29 |
| §8 | Event-specific encryption / crypto-erasure evaluated | ✅ | Evaluated (THREAT-MODEL §5, ADR 0036): not used; volume removal + credential deletion, disk encryption at rest on Azure; per-event keys recorded as a later option | S28 |
| §8 | Manual early destruction with confirmation | ✅ | `POST /destroy` with slug confirmation; lifecycle.test | — |
| §8 | Stale jobs or delayed messages cannot recreate destroyed environments | ✅ | `tests/integration/beta-limits.test.ts`: delayed telemetry refused and an orchestrator restart recreates nothing after destruction (S20) | — |

## §9 Authentication and security

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §9 | Passwordless email codes; expiring, single-use; attempts limit | ✅ | `routes/auth.ts`; auth.test | — |
| §9 | Roles: platform admin, owner, event admin, observer, public observer | ✅ | ADR 0017–0019; collaborators.test, public.test, admin.test | — |
| §9 | Invite collaborators by email; revoke | ✅ | `routes/members.ts`; collaborators.test | — |
| §9 | Private by default; public read-only with disclosure | ✅ | ADR 0018; public.test | — |
| §9 | Email-based access allowlists | ✅ | Membership by email is the allowlist (ADR 0017) | — |
| §9 | Separate dashboard and ingestion CIDR allowlists on every surface | ✅ | `ipallow.ts`; public.test (REST, WS, MQTT, LoRaWAN) | — |
| §9 | Trusted proxy for client IPs | ✅ | `hosts.ts` ProxyTrust; unit hosts.test | — |
| §9 | HTTPS / encrypted protocols | ✅ | Traefik TLS, MQTTS; routing.test | — |
| §9 | Secure sessions; host-only cookie across subdomains | ✅ | routing.test "session cookie" | — |
| §9 | Auth rate limiting | ✅ | `rl:code:*`, `rl:verify:*`; auth.test | — |
| §9 | Device credentials; rotation; revocation | ✅ | lifecycle.test, mqtt.test, websocket.test | — |
| §9 | Secret management (hashed tokens, master key, env) | ✅ | `crypto.ts`; tokens stored as SHA-256; production refuses dev key | — |
| §9 | Authorization on every event route | ✅ | single `loadEventFor` (`access.ts`); collaborators.test role matrix | — |
| §9 | Cross-event isolation (API, DB, exports, WS, MQTT) | ✅ | isolation.test, mqtt.test, websocket.test, live.test | — |
| §9 | Input validation (zod everywhere) | ✅ | `parseBody` | — |
| §9 | Resource quotas | ✅ | Container limits, device cap, rate tiers, storage quota, job limits (S25, ADR 0031) | — |
| §9 | Request and payload size limits | ✅ | bodyLimit on ingestion (2 MiB), WS 1 MiB frames; websocket.test | — |
| §9 | Abuse prevention | ✅ | Auth, demo, ingestion, enrollment and reservation limits (S25, ADR 0031) | — |
| §9 | Secure WebSocket authentication | ✅ | websocket.test, live.test | — |
| §9 | MQTT topic-level authorization | ✅ | mqtt.test "topic ACLs" | — |
| §9 | Administrative audit logging | ✅ | `audit_log`; admin.test | — |
| §9 | Common web vulnerabilities (CSRF via Origin, headers, XSS via React) | ✅ | Origin checks, security headers; adversarial.test (proto pollution, injection strings, XXE, formulas); chart SVG escaping unit test (security.test) | S28 |
| §9 | No arbitrary user validation code | ✅ | Data-driven schema only | — |
| §9 | No payloads/secrets in shared logs | ✅ | adversarial.test scans api, orchestrator and event worker logs for tokens, codes, session cookies and a payload marker | S28 |
| §9 | Explicit adversarial tests (cross-event API, DB, exports, WS, MQTT) | ✅ | isolation.test et al. | — |
| §9 | Production email configurable | ✅ | `SMTP_*` env | — |
| §9 | Server-side membership checks | ✅ | `access.ts` | — |
| §9 | Internal Docker services unreachable | ✅ | Only Traefik and MQTT published; monitoring on loopback; routing.test | — |

## §10 Device communication and §12 telemetry reliability

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §10 | HTTPS REST | ✅ | `routes/ingest.ts`; lifecycle.test | — |
| §10 | MQTT over TLS | ✅ | `mqtt.ts`; mqtt.test | — |
| §10 | Secure WebSockets | ✅ | `ws-ingest.ts`; websocket.test | — |
| §10 | LoRaWAN via network-server integrations | ✅ (⛔ live) | ADR 0016; lorawan.test. Not validated against a real TTN/ChirpStack server (needs an account and hardware) | — |
| §10 | Extensible protocol adapter architecture; common pipeline | ✅ | `ingest-core.ts` shared by all | — |
| §10 | No CoAP | ⊘ | §10, §29 | — |
| §10 | Manual registration | ✅ | lifecycle.test | — |
| §10 | Bulk CSV registration | ✅ | lifecycle.test, groups.test | — |
| §10 | Automatic registration with restricted enrollment tokens (expiry, permissions, device limit) | ✅ | Enrollment tokens (limit, expiry, group, revocation, abuse limits); `integration/onboarding.test.ts` (S22, ADR 0028) | — |
| §10 | Aliases and descriptions | ✅ | `name`, `description` | — |
| §10 | Device groups | ✅ | ADR 0022; groups.test | — |
| §10 | Connectivity testing | ✅ | `GET /api/v1/ping`, per-device diagnostics, refused-connection log; onboarding.test (S22, ADR 0028) | — |
| §10 | Device status monitoring | ✅ | Online window from expected interval (D7); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §10 | Configurable expected reporting intervals | ✅ | Event-level (`expectedIntervalSeconds`, S20) and per-device intervals (S21); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §10 | Offline detection | ✅ | Online/offline status plus `offline` rules; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §10 | Event-specific API documentation and connection instructions | ✅ | Connect panel snippets per event; per-event OpenAPI 3.1 (authenticated with fields, public endpoint-only); contract test in onboarding.test (S22, ADR 0028) | — |
| §10 | Examples: cURL, Python, JavaScript, ESP32, Arduino, Raspberry Pi, MQTT clients | ✅ | `examples/` (cURL and mosquitto executed by `integration/examples.test.ts`; ESP32, Arduino, Raspberry Pi), Python and JS SDKs (integration-tested) (S22, ADR 0028) | — |
| §10 | QR provisioning without exposing long-lived credentials | ✅ | Single-device `cxp_` codes (≤ 1 h) rendered as QR client-side; no device token in the QR; onboarding.test (S22, ADR 0028) | — |
| §10 | Tested vs hardware-requiring examples distinguished | ✅ | Validation status table in `examples/README.md`; firmware marked not hardware-validated (S22, ADR 0028) | — |
| §12 | Message IDs, measurement + receipt timestamps | ✅ | `telemetry_raw` | — |
| §12 | Durable storage; ack after commit | ✅ | ADR 0003, 0008, 0009; tests "ack only after commit" | — |
| §12 | Duplicate detection; idempotency; out-of-order; batch | ✅ | lifecycle.test | — |
| §12 | Backpressure, bounded queues | ✅ | Backlog-driven protection (held to reserved rate, then 503 pause); WS/MQTT bounds (S25, ADR 0031) | — |
| §12 | Explicit errors and retry guidance | ✅ | Retry-After on 429; rate-limit body with `limitPer10s`; documented in OpenAPI and docs/integrations/devices.md (S22, ADR 0028) | — |
| §12 | Ack semantics documented per protocol | ✅ | ADRs 0003, 0008, 0009, 0016 | — |
| §12 | Queued data survives restarts | ✅ | Commit to event DB before ack; no in-memory queue | — |
| §12 | SDKs/firmware with local buffering, retry, backoff, timestamp preservation | ✅ | Python (SQLite) and JS (file/localStorage) SDKs: buffering, backoff, dedupe, timestamp preservation, ack handling; Python 7 + JS 5 integration tests (S22, ADR 0028) | — |
| §12 | Delayed/duplicate uploads don't corrupt analysis | ✅ | late handling in `processor.ts`; history and analytics tests | — |
| §12 | Limitation (unrecorded data unrecoverable) documented | ✅ | Stated in the Connect panel, SDK docs and docs/integrations/devices.md (S22, ADR 0028) | — |
| §12 | Live telemetry inspector: accepted, rejected, errors, connection status, last received, frequency | ✅ | `InspectorPanel` + `/inspector`: accepted/rejected stream with errors and payloads, per-device status, last received, measured vs expected interval, protocol, last refusal; setup.test (S23, ADR 0029) | — |
| §12 | Bounded rejected-payload retention | ✅ | `REJECTED_KEEP = 1000` | — |
| §12 | Enough diagnostics to self-serve firmware/auth/connectivity problems | ✅ | Diagnostics show refusal reasons (incl. rotated tokens), validation errors and hints (S22, ADR 0028) | — |

## §11 Custom telemetry schemas

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §11 | Field name, label, type, unit, required, min/max, enum, visualization, warning thresholds, description | ✅ | `fieldDefSchema` in `telemetry.ts`; unit telemetry.test | — |
| §11 | Types: number, integer, string, boolean, timestamp, bounded JSON | ✅ | `FIELD_TYPES`, `MAX_JSON_FIELD_BYTES` | — |
| §11 | Semantic mapping: lat, lon, altitude, battery, speed, heading, signal | ✅ | `SEMANTIC_KEYS` | — |
| §11 | No GPS required; manual stationary locations; location-less devices usable | ✅ | `manual_lat/lon`; `loadState` | — |
| §11 | Schema UI exposes all field options without code | ✅ | Form editor: name, label, type, unit, required, min/max, enum, warn below/above, visualization; presets; version history (S23, ADR 0029) | — |
| §11 | Dynamically generated device panels | ✅ | Panel honours visualization (gauge/text/hidden), highlights warning ranges, shows groups and expected interval (S23, ADR 0029) | — |
| §11 | Generated telemetry charts | ✅ | Per-field history charts in the device panel (`/devices/:id/series`), plus analytics/report charts (S23, ADR 0029) | — |
| §11 | Generated filters | ✅ | Group filters and a numeric value filter on the live map (S24, ADR 0030) | — |
| §11 | Generated validation rules | ✅ | `validateMessage` | — |
| §11 | Generated alert configuration options | ✅ | Rule form lists schema fields by type, units and enum values; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §11 | Generated analytics | ✅ | analytics per field and semantic mapping | — |
| §11 | Generated export columns | ✅ | CSV/Parquet columns from schema (archive.test); Excel removed (SPEC §0.13) | — |
| §11 | Schema versioning during active events; data keeps its schema version | ✅ | `schema_versions`, `telemetry_raw.schema_version`; archive `schema-history.json` | — |
| §11 | Original payloads kept separately from normalized telemetry | ✅ | `payload_text`; archive.test key order | — |
| §11 | Additional fields policy without silent discard | ✅ | `additionalFields: keep|reject` | — |
| §11 | Schema templates for common device categories | ✅ | Presets from 6 built-in templates in the schema editor and wizard (S23, ADR 0029) | — |
| §11 | Warning thresholds used in UI/alerts | ✅ | Device panel warnings (S23); alert rules for alerts (S21) (S23, ADR 0029) | — |

## §13 Common operating picture and mapping

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §13 | Map-first COP, standard dashboard (no builder) | ✅ | `EventPage.tsx` Map tab | — |
| §13 | Navigation: Overview, Live Map, Devices, Groups, Geofences, Alerts, Playback, Analytics, Reports, Data Export, Settings | ✅ | Overview, Map, Playback, Analytics, Reports, Schema, Devices, Groups, Geofences, Alerts & rules, Simulate, Data, Team, Settings (S24, ADR 0030) | — |
| §13 | MapLibre GL JS | ✅ | `MapView.tsx` | — |
| §13 | Street map (OpenFreeMap default) | ✅ | `MAP_STYLE` | — |
| §13 | Satellite imagery (configurable provider) | ✅ | Configurable raster provider (`MAP_SATELLITE_TILES`), shown unavailable until set; unit/geo.test providers (S24, ADR 0030) | — |
| §13 | Terrain / 3D terrain | ✅ | raster-DEM terrain + hillshade + pitch; dev uses AWS terrain tiles; Playwright 3D screenshot (S24, ADR 0030) | — |
| §13 | Altitude visualization | ✅ | Altitude in labels and 3D columns from the altitude mapping; mapfeatures.test (S24, ADR 0030) | — |
| §13 | Live device markers | ✅ | e2e ui.spec | — |
| §13 | Clustering | ✅ | Cluster toggle (GeoJSON clustering, click to expand) (S24, ADR 0030) | — |
| §13 | Device colours and icons | ✅ | Per-device icon (5 shapes) and colour via PATCH; group/status colours otherwise (S24, ADR 0030) | — |
| §13 | Group filtering | ✅ | groups.test, e2e | — |
| §13 | Historical trails | ✅ | Playback trails | — |
| §13 | Heatmaps | ✅ | Analytics heat layer | — |
| §13 | Custom markers | ✅ | Marker tool and `map_features` (S24, ADR 0030) | — |
| §13 | Waypoints | ✅ | Route tool (named waypoint LineStrings) (S24, ADR 0030) | — |
| §13 | Distance measurement | ✅ | Haversine, live to pointer; unit/geo.test, Playwright (S24, ADR 0030) | — |
| §13 | Area measurement | ✅ | Spherical polygon area; unit/geo.test (S24, ADR 0030) | — |
| §13 | Polygon drawing | ✅ | Click-to-draw geofence; e2e | — |
| §13 | Circle and rectangle drawing | ✅ | Circle (64-gon) and rectangle geofence tools; Playwright draws a circle (S24, ADR 0030) | — |
| §13 | KML import | ✅ | Browser parser (no DOCTYPE/entities, 2 MiB) + API validation; unit/geo.test, mapfeatures.test (S24, ADR 0030) | — |
| §13 | GeoJSON import | ✅ | As overlay or geofences; Playwright import (S24, ADR 0030) | — |
| §13 | Map overlays | ✅ | `map_features` overlays from imports (S24, ADR 0030) | — |
| §13 | Automatic map fitting | ✅ | Auto-fit on first positions; Fit devices button (S24, ADR 0030) | — |
| §13 | Configurable map layers | ✅ | Layers menu (devices, labels, geofences, overlays, trails); persisted per event in the browser (S24, ADR 0030) | — |
| §13 | Unavailable layers clearly indicated | ✅ | Disabled with reasons in the toolbar (S24, ADR 0030) | — |
| §13 | Tile fallback when provider unavailable | ✅ | Offline grid style on basemap failure with a notice (S24, ADR 0030) | — |
| §13 | Alternative map providers configurable | ✅ | `MAP_STYLE_*` overrides; docs/map-providers.md (S24, ADR 0030) | — |
| §13 | Satellite/terrain with a real provider key | ⛔ | Satellite needs an owner-chosen provider and key (terrain works keyless in dev) | — |
| §13 | Device panel: name, id, groups, status, last seen, location, latest values | ✅ | Map tab detail panel; e2e | — |
| §13 | Device panel: history graphs, trail, recent alerts, configuration | ✅ | History charts, trail on the map, recent alerts, configuration (S23, ADR 0029) | — |
| §13 | Coalesced updates, no full history in browser | ✅ | ADR 0010 debounce; bounded history API | — |
| §13 | Desktop, tablet, mobile | 🟡 | Responsive CSS; no systematic viewport review | S26 |
| §13 | Map performance at 100 devices / 1 Hz | 🟡 | Measured in headless Chromium (S27 follow-up): 100 devices, 36 fps during live updates (software WebGL), stable heap; 1 Hz isn't offered on the free tier (one reading per 10 s, ADR 0034); not measured on real GPUs | — |

## §14 Geofences and alert engine

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §14 | No-code rule UI | ✅ | Rule form for every kind with severity, persistence, cooldown and targets (`AlertsTab`); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Battery below threshold / temperature / altitude limits | ✅ | Threshold rules on any numeric field; lifecycle.test | — |
| §14 | Device not reported for duration (offline) | ✅ | `offline` rules on a worker timer; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Geofence enter / exit | ✅ | `processor.ts`; lifecycle.test | — |
| §14 | Dwell (remains within zone) | ✅ | `dwell` rules using `geofence_membership.since`; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Proximity to another device | ✅ | `proximity` rules with `ST_DWithin` on a geography GiST index; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Custom field condition (string/boolean/enum equals, etc.) | ✅ | `condition` rules (=, !=, contains, not contains, is true/false, enum-checked); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Targets: device, group, all | ✅ | ADR 0022; groups.test | — |
| §14 | Severity | ✅ | info / warning / critical on rules and alerts; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Cooldowns | ✅ | `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Persistence duration | ✅ | Measured-time persistence; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Acknowledgement | ✅ | `POST …/alerts/:aid/acknowledge` (owner, administrators); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Resolution tracking (current vs resolved vs historical) | ✅ | open → acknowledged → resolved (condition cleared, manual, rule removed, historical); filters in the Alerts tab; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Enable/disable | ✅ | `PATCH …/rules/:rid` and toggle; disabling resolves open alerts (D5); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Efficient geospatial evaluation and proximity (no all-pairs per message) | ✅ | GiST on geofences and on `device_state` geography; one indexed query per message for proximity; `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Delayed telemetry doesn't create misleading current alerts | ✅ | Historical alerts for data delayed > max(120 s, 3 × interval); current alert raised only from current data (D6); `tests/integration/alerts.test.ts`, `tests/unit/rules.test.ts` (S21, ADR 0027) | — |
| §14 | Geofence entity: circles, rectangles, GeoJSON polygons | ✅ | Circle/rectangle/polygon drawing and polygon imports; rename and disable (S24, ADR 0030) | — |
| §14 | In-app only | ✅ | No external delivery exists | — |

## §15 Playback, §16 analytics, §17 reporting and data ownership

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §15 | Scrubber, play/pause, speed, date/time range | ✅ | `pages/Playback.tsx`; e2e | — |
| §15 | Device and group filters | ✅ | groups.test, e2e | — |
| §15 | Positions, trails, values at t, comparisons | ✅ | history.test, playback.test | — |
| §15 | Geofence events, alerts, annotations on timeline | ✅ | history.test | — |
| §15 | Live vs playback distinction | ✅ | amber styling, banner; e2e | — |
| §15 | Responsive with large data (bounded, sampled) | ✅ | history.test sampling | — |
| §15 | Missing/interpolated distinguished | ✅ | playback.test | — |
| §15 | Annotations by authorized researchers | ✅ | history.test, collaborators.test | — |
| §16 | Total messages, availability, uptime, frequency, missing/delayed | ✅ | analytics.test | — |
| §16 | Min/max/mean/median/variability, trends, distributions | ✅ | analytics.test | — |
| §16 | Device and group comparisons | ✅ | groups.test analytics aggregates | — |
| §16 | Battery, distance, speed, time in zones, violations, alert frequency | ✅ | analytics.test | — |
| §16 | Configurable outliers; heatmap and coverage | ✅ | analytics.test IQR/z | — |
| §16 | Methods, limitations, no fabrication, measured vs derived | ✅ | analytics.test notes/nulls | — |
| §16 | No AI | ✅ | none | — |
| §16 | Bounded background workloads not affecting ingestion | ✅ | S27: report + archive + analytics + 12 export downloads on 100k messages with ingestion at 20 msg/s: ingest p95 9.9 ms; two OOM defects found and fixed (ADR 0033) | — |
| §17 | Individual exports: JSONL, CSV, GeoJSON | ✅ | lifecycle.test, archive.test | — |
| §17 | Parquet individually | 🟡 | Only inside the archive (Excel removed, SPEC §0.13) | — |
| §17 | PDF | ✅ | reports.test | — |
| §17 | Original payloads preserved; metadata envelope | ✅ | archive.test | — |
| §17 | Credentials excluded | ✅ | archive.test credential scan | — |
| §17 | Rejected payload export | ✅ | archive diagnostics | — |
| §17 | Archive layout, manifest, checksums | ✅ | archive.test | — |
| §17 | Streamed generation, quotas, expiry, cleanup, event-owned storage | ✅ | archive.test; measure-archive.ts | — |
| §17 | Exports cannot outlive destruction | ✅ | stored in event DB, destroyed with it | — |
| §17 | PDF contents (overview … methodology) | ✅ | reports.test | — |
| §17 | PDF quality for academic use (basemap on maps) | 🟡 | Track plot has no basemap (stated in the report); layout reviewed once in S7 | S26 |
| §17 | Preview and download | ✅ | reports.test | — |
| §17 | Provisional label | ✅ | reports.test | — |
| §17 | Rendering in containers | ✅ | worker image | — |
| §17 | Export/analytics workload limits (concurrency, quotas) | ✅ | Per-event hourly limits on report, archive and analytics requests + one-at-a-time worker execution (S25, ADR 0031) | — |

## §18 Templates

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §18 | Save schema, groups, geofences, map, rules | ✅ | templates.test | — |
| §18 | Dashboard preferences, device configuration patterns | 🟡 | Not included | S23 |
| §18 | No telemetry, credentials, annotations, reports | ✅ | ADR 0023; templates.test | — |
| §18 | Explicit consent before saving locations/geofences | ✅ | Server requires `locationConsent` to keep geofences/map centre, else strips them; audit entry; templates.test (S23, ADR 0029) | — |
| §18 | Built-in: GPS tracking, drones, robotics, environmental, weather, search-and-rescue | ✅ | Drones, environmental, robotics, search-and-rescue, GPS tracking, weather stations (S23, ADR 0029) | — |
| §18 | Clones get new credentials, storage, lifecycle | ✅ | templates.test | — |
| §18 | Template location privacy reviewed | ✅ | Consent gate and stripping by default (S23, ADR 0029) | — |
| §18 | Private to owner | ✅ | templates.test | — |
| §18 | Quick launch | ✅ | Create from template; e2e | — |

## §19 Simulator and public demo

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §19 | Containerized simulator through the real pipeline | ✅ | `services/simulator`; lifecycle.test | — |
| §19 | Stationary, random, waypoint, formation, vehicle movement | ✅ | Shared generator for CLI and dashboard; unit/scenarios.test (S23, ADR 0029) | — |
| §19 | Configurable intervals; device count | ✅ | Dashboard form and CLI (S23, ADR 0029) | — |
| §19 | Battery depletion, sensor fluctuations | ✅ | (S23, ADR 0029) | — |
| §19 | Intermittent connectivity, offline buffering, delays, duplicates | ✅ | sim.ts offline/duplicates/out-of-order; lifecycle.test | — |
| §19 | Geofence violations | ✅ | Route through the first geofence (S23, ADR 0029) | — |
| §19 | Invalid payloads | ✅ | `invalidRate`; rejected messages visible in the inspector (S23, ADR 0029) | — |
| §19 | Deterministic modes, seeds | ✅ | `mulberry32` seed | — |
| §19 | Researcher-operated from the dashboard (start/pause/resume/stop, count, frequency, scenario) up to the device limit | ✅ | Simulate tab: start/pause/resume/stop/remove devices, count, interval, scenario, faults, seed, duration; simulations.test, Playwright (S23, ADR 0029) | — |
| §19 | Simulated devices distinguished from physical | ✅ | Flag in API/map/inspector/archive, badge in UI, unusable credentials (S23, ADR 0029) | — |
| §19 | Simulation applies normal quotas | ✅ | Device cap (locked) and ingestion rate limits apply (`sim` protocol not exempt) (S23, ADR 0029) | — |
| §19 | Launch Live Demo, 4 scenarios | ✅ | ADR 0021; demo.test, e2e | — |
| §19 | Demo shows telemetry, maps, geofences, alerts, statistics, analytics, playback | ✅ | demo.test, e2e | — |
| §19 | Isolated, bounded, rate-limited, shared stacks | ✅ | demo.test | — |

## §20 Capacity management and scheduling

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §20 | No automatic purchasing | ✅ | none | — |
| §20 | Concurrent event admission with full lifecycle window | ✅ | `routes/events.ts` overlap on `provision_at..expires_at`; events.test | — |
| §20 | Resource manager using CPU, memory, disk, DB storage, msg/s, payload sizes, queue depth, devices, viewers, exports, network, container usage | ✅ | Admission (environments), tiered allowances from backlog and host disk, storage quota, message rates and payload limits, worker container limits; container CPU/memory/network monitored for operators (S25, ADR 0031) | — |
| §20 | Global and per-event limits configurable | ✅ | Global concurrency, per-event allowance tiers, per-device rate, storage quota, reservation limits (env) (S25, ADR 0031) | — |
| §20 | Control-plane reservation, conservative DB settings | ✅ | ADR 0007; specs.ts | — |
| §20 | Adaptive allowances: higher frequency when few events | ✅ | Opportunistic tier up to the hard cap while environments are free; capacity.test (S25, ADR 0031) | — |
| §20 | Reserved vs opportunistic vs emergency throttling distinguished | ✅ | Tiers reported in API, 429 bodies and the Overview (S25, ADR 0031) | — |
| §20 | Existing reservations never reduced by new events | ✅ | Reserved rate derived from the reservation itself; admission never touches existing events (S25, ADR 0031) | — |
| §20 | Limits, throttling, backpressure communicated | ✅ | Allowance panel, 429/503/507 bodies with tier, reason and Retry-After (S25, ADR 0031) | — |
| §20 | Limits from benchmarks | ✅ | Defaults justified by S27 measurements; DB and worker memory raised to 256 MiB; storage quota coverage stated (ADR 0033) | — |
| §20 | Application-level storage quotas; no reliance on volume quotas | ✅ | `EVENT_STORAGE_QUOTA_MB` on pg_database_size (507) (S25, ADR 0031) | — |
| §20 | Reservation in advance | ✅ | Scheduling reserves the full window; calendar; confirmation email (S25, ADR 0031) | — |
| §20 | Availability calendar | ✅ | `/api/capacity/calendar`, dashboard and operator views (S25, ADR 0031) | — |
| §20 | Reservation confirmation | ✅ | Confirmation email with windows and reserved rate; capacity.test (S25, ADR 0031) | — |
| §20 | Reservation cancellation | ✅ | `POST /api/events/:id/cancel`, email, receipt; capacity frees immediately (S25, ADR 0031) | — |
| §20 | Alternative available dates | ✅ | On refusal and in the wizard capacity check; capacity.test (S25, ADR 0031) | — |
| §20 | Waiting list | ✅ | Offer-by-email matcher (no holds); capacity.test (S25, ADR 0031) | — |
| §20 | Automatic provisioning; failed-provisioning recovery | ✅ | lifecycle.test; admin retry | — |
| §20 | Oversubscription and reservation abuse prevention | ✅ | Advisory lock; horizon, future-reservation and cancellation limits; capacity.test (S25, ADR 0031) | — |
| §20 | No unused containers before preflight | ✅ | provisioning at `provision_at` | — |
| §20 | Per-event ingestion limits | ✅ | Tiered per-event + per-device limits (S25, ADR 0031) | — |
| §20 | Network consumption monitoring/limits | ✅ | Per-container network rates in the admin dashboard (S12) and Prometheus; ingestion bounded by message rates and payload size limits (no separate byte quota) (S25, ADR 0031) | — |
| §20 | Queue-depth monitoring | ✅ | Backlog per event drives protection tiers; shown to researchers and operators (S25, ADR 0031) | — |
| §20 | Emergency infrastructure protection | ✅ | Backlog/disk protection and pause tiers (S25, ADR 0031) | — |

## §21 Administration and §24 feedback

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §21 | Separate admin dashboard; event states; failed; deletion status | ✅ | ADR 0019; admin.test | — |
| §21 | Devices, ingestion rates, CPU, memory, disk, container usage, DB storage, queue depth | ✅ | admin.test; orchestrator `/stats` | — |
| §21 | Network utilization | ✅ | Container network rx/tx rates (S12) (S25, ADR 0031) | — |
| §21 | Capacity reservations; manage reservations | ✅ | Operator Reservations section (calendar, reservations, waiting list); removal with reason (S25, ADR 0031) | — |
| §21 | Health, feedback, audit | ✅ | admin.test, status-feedback.test | — |
| §21 | Controls: pause registrations/creation, capacity, quotas, maintenance, suspend, retry | ✅ | admin.test | — |
| §21 | No routine access to telemetry; predefined operations only | ✅ | admin.test asserts no payloads | — |
| §21 | App-level vs infrastructure access documented | ✅ | THREAT-MODEL §6 (operators vs host administrators) | S28 |
| §21 | Public status page | ✅ | status-feedback.test | — |
| §24 | Bugs, features, usability, consented diagnostics with preview | ✅ | status-feedback.test | — |
| §24 | Admin triage and resolution | ✅ | status-feedback.test | — |

## §22 UI/UX, branding, landing and §23 PWA

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §22 | Brand name, tagline, descriptor | ✅ | Landing, manifest | — |
| §22 | Original logo (observation rings, coordinates) | ✅ | Survey-reticle mark with observation rings and points; instrument-bar wordmark (S26, ADR 0032) | — |
| §22 | Visual direction (instrumentation, mission control, cartography) | ✅ | Graphite/brass/teal palette, Plex Sans + Mono readouts, lifecycle strip, survey-grid product figure; screenshots reviewed (owner review pending) (S26, ADR 0032) | — |
| §22 | Design tokens | ✅ | Type, spacing, radius and colour tokens (S26, ADR 0032) | — |
| §22 | Light and dark themes | ✅ | System default, persistent toggle, basemap follows theme; screenshots in both (S26, ADR 0032) | — |
| §22 | Restrained palette; info/warning/critical distinction | ✅ | Accent reserved for live state; severity inks; brass accents (S26, ADR 0032) | — |
| §22 | Loading, empty, error states | 🟡 | Consistent loading/empty styles added and used in key views; older screens still use plain text states | S31 |
| §22 | Accessibility; keyboard navigation | ✅ | Tablist with arrow keys, skip link, focus rings, axe WCAG 2 A/AA with no serious/critical violations on 5 key pages (S26, ADR 0032) | — |
| §22 | Responsive layouts | ✅ | Desktop/tablet/phone screenshots reviewed and corrected (S26, ADR 0032) | — |
| §22 | Map as centerpiece | ✅ | Viewport-height map tab with overlay toolbar (S26, ADR 0032) | — |
| §22 | Landing: problem, audience, lifecycle, protocols, schemas, mapping, ownership, privacy, beta, use cases, demo, docs, future capabilities, CTAs | ✅ | All spec sections, coming-soon list, CTAs (create event, demo, docs) (S26, ADR 0032) | — |
| §22 | SEO metadata; dashboards not indexed | ✅ | Meta/OG tags, generated robots.txt and sitemap, noindex meta + X-Robots-Tag on private routes (S26, ADR 0032) | — |
| §22 | Five-minute onboarding validated | 🟡 | Wizard is 6 short steps; not timed with real users (owner review) | S31 |
| §22 | Developer documentation page | ⬜ | — | S22 |
| §23 | Installable PWA; shell-only SW; offline page | ✅ | ADR 0024; pwa.test, e2e | — |
| §23 | Mobile priorities (map, status, alerts, telemetry, groups) | ✅ | Phone layout: map, status, alerts, devices; toolbar collapses (S26, ADR 0032) | — |
| §23 | Stale vs live distinguished | ✅ | live status indicator; S3 | — |
| §23 | No protected-response caching | ✅ | pwa.test | — |
| §23 | No native apps | ⊘ | §23, §29 | — |

## §25 Portfolio strategy

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §25 | Private `conspectus-platform` repo | ⊘ | §0.4: one public monorepo replaces the split. | — |
| §25 | `conspectus` portfolio README with screenshots, diagrams, lifecycle, challenges, ADRs, security, benchmarks, stack, methodology, links | ✅ | README.md: screenshots, Mermaid architecture/lifecycle/deployment diagrams, measured numbers labelled by source, security model, stack, packages, AI-assisted development, links | S30 |
| §25 | `conspectus-sdk` | ✅ | `sdk/python`, `sdk/javascript`: README (with Docker usage), LICENSE, tests; each installed alone in a clean container and run against the public deployment; publication steps in docs/PACKAGES.md | S30 |
| §25 | `conspectus-simulator` package with Docker and scenarios | ✅ | `services/simulator`: package.json, Dockerfile, README, LICENSE; image built from the folder alone and run over HTTP, WebSocket and MQTT against a stack | S30 |
| §25 | `conspectus-examples` | ✅ | `examples/`: LICENSE, validation table, Docker usage; publication in docs/PACKAGES.md | S30 |
| §25 | No secrets or private infrastructure in public components | ✅ | gitleaks in CI | — |
| §25 | Licensing and third-party obligations | ✅ | THIRD_PARTY_LICENSES.md (update as deps change) | — |
| §25 | AI-assisted development documented | ✅ | README "How it was built"; docs/CASE-STUDY.md "Working with an AI coding agent" | S30 |
| §25 | Engineering case study / interview guide | ✅ | docs/CASE-STUDY.md (decisions, failures and fixes, interview questions) | S30 |
| §25 | Tradeoffs, rejected alternatives, limitations, measured results | ✅ | docs/CASE-STUDY.md, README measured table, ADRs 0001–0038 | S30 |
| §25 | Publication process documented (no publishing) | ✅ | docs/PACKAGES.md (monorepo publish or subtree split; trusted publishing; nothing executed) | S30 |

## §26 Testing and validation

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §26 | Unit, integration, e2e, protocol, isolation, lifecycle, regression, health | ✅ | 180 Vitest + 11 Playwright (S18) | — |
| §26 | API contract tests (OpenAPI) | ✅ | OpenAPI contract test in `integration/onboarding.test.ts` (S22, ADR 0028) | — |
| §26 | Database tests (migrations) | ✅ | migrations run in every test start | — |
| §26 | Security tests (dedicated) | ✅ | tests/integration/adversarial.test.ts (7 tests: malicious payloads, oversized bodies/batches/frames, imports, log hygiene); found and fixed a deep-nesting crash | S28 |
| §26 | Accessibility tests | ✅ | `tests/e2e/visual.spec.ts` axe scan (S26, ADR 0032) | — |
| §26 | Responsive design tests | ✅ | Screenshot harness at 3 sizes × 2 themes (S26, ADR 0032) | — |
| §26 | Performance tests | ✅ | `scripts/bench.sh`, k6 profile `bench` (S27) | — |
| §26 | Container lifecycle and recovery tests | 🟡 | Reconcile on API recreate; no kill-mid-provisioning test | S20 |
| §26 | Required scenarios: registration … public demo limits (36 items) | 🟡 | Covered except: capacity reservation flow, schema evolution test (partial), recovery after interrupted provisioning/destruction, container restarts, host restart, resource exhaustion, mobile usability | S20, S25, S27 |
| §26 | Adversarial: abusive enrollment, invalid map imports, unauthorized admin ops | ✅ | Enrollment abuse (S22); invalid/oversized/self-intersecting imports (mapfeatures.test, unit/geo.test) (S24, ADR 0030) | — |
| §26 | Unauthorized requests cannot create containers | ✅ | No API path reaches Docker; specs.test | — |
| §26 | Docker acceptance: clean start, health, migrations, discovery, persistence, isolation, cleanup | ✅ | health.test, lifecycle.test | — |
| §26 | Production configuration validation | ✅ | Invariant checker, local production boot (13 checks + backup + restore drill), full suite on the runtime image (271 passed) | S29 |
| §26 | Image build reproducibility; resource limit enforcement; network exposure | ✅ | Locked deps (`npm ci`); limits asserted in specs.test; production exposure, limits and restart policies asserted by scripts/check-production-compose.ts | S28, S29 |
| §26 | Tests that need a clean host/real server documented | 🟡 | TESTING.md partial | S31 |
| §26 | k6 workloads (100 dev @1 s and @5 s, concurrent events, viewers, large history, reports/exports, bursts, reconnect storms) | ✅ | All recorded, labelled local (TESTING.md S27), plus demo traffic alongside | — |
| §26 | Record CPU, memory, per-container, per-event DB, storage growth, throughput, latency, dashboard latency, queue depth, errors, provisioning, destruction, export time | ✅ | All recorded per workload (TESTING.md S27, `artifacts/bench/<run>/results.json`) | — |
| §26 | Benchmarks on production-like Ubuntu server | ⛔ | Requires an Azure VM (owner authorization) | — |
| §26 | Visual validation at three sizes, both themes | ✅ | 36 screenshots per run, reviewed, 1 full + 2 corrective passes (S26, ADR 0032) | — |
| §26 | Validation integrity | ✅ | Failures reported in PROGRESS | — |

## §27 Deployment and operations

| Ref | Requirement | Status | Evidence / notes | Milestone |
|---|---|---|---|---|
| §27 | Local compose | ✅ | `compose.yaml` | — |
| §27 | Production compose | ✅ | `compose.production.yaml` (ADR 0037) | S29 |
| §27 | Multi-stage Dockerfiles | ✅ | `Dockerfile` | — |
| §27 | Env templates | ✅ | `.env.example` (dev), `.env.production.example` (placeholders; required vars fail compose if missing) | S29 |
| §27 | Containerized migrations/init | ✅ | `migrate` service | — |
| §27 | Reverse proxy config; wildcard TLS instructions | ✅ | Production Traefik booted locally (redirect, HSTS, TLS ≥ 1.2, sniStrict, MQTTS); DNS-01 wildcard steps in DEPLOYMENT.md; issuance itself needs Azure (owner) | S29 |
| §27 | Firewall configuration / Azure NSG | ✅ | NSG in Terraform (80/443/8883, SSH from owner CIDRs, explicit deny); ufw in Ansible | S29 |
| §27 | Ansible server setup | ✅ | `infrastructure/ansible/site.yml` (syntax-checked) | S29 |
| §27 | Terraform (Azure, plan-only) | ✅ | `infrastructure/terraform` (validated; plan/apply are owner-only) | S29 |
| §27 | GitHub Actions CI | ✅ | `.github/workflows/ci.yml` | — |
| §27 | CI lint step | ✅ | hadolint, shellcheck, compose config + production invariants in scripts/security-scan.sh (CI `security` job, report-only); TypeScript strict typecheck | S28 |
| §27 | CI image vulnerability scanning, SBOM, dependency audit | ✅ | scripts/security-scan.sh: npm audit (0), Trivy on the runtime image (0 HIGH/CRITICAL after fixes), CycloneDX SBOM, repo config/secret scan (ADR 0036) | S28 |
| §27 | CI compose config validation | ✅ | CI `security` job (infra-validate, invariants) and `production-smoke` job | S29 |
| §27 | Health checks, restart policies | ✅ | Every production service has a health check (except one-shot jobs) and `restart: unless-stopped` (enforced) | S29 |
| §27 | Resource limits for control plane | ✅ | Memory, CPU and PID limits on every production service (enforced by the invariant checker) | S29 |
| §27 | Log rotation | ✅ | json-file 3 × 10 MB per container in both compose files; Docker daemon default via Ansible | S29 |
| §27 | Monitoring configuration | ✅ | ADR 0025; monitoring smoke test | — |
| §27 | Troubleshooting, upgrade and rollback guides | ✅ | DEPLOYMENT.md §7–8 | S29 |
| §27 | Backup policy (control plane only) and recovery | ✅ | docs/BACKUPS.md, `backup` service + systemd timer, restore drill (run in the production smoke test) | S29 |
| §27 | Production email provider configuration | ✅ | SMTP TLS + auth (`apps/api/src/mail.ts`, mail.test), provider requirements in DEPLOYMENT.md and SECRETS.md; delivery needs real credentials | S29 |
| §27 | Map provider configuration doc | ✅ | docs/map-providers.md (S24, ADR 0030) | — |
| §27 | Cost controls and external cost list | ✅ | DEPLOYMENT.md §3 cost table and budget alert (prices to confirm in the Azure calculator) | S29 |
| §27 | Real Azure deployment, DNS delegation, DNS-01 credentials, SMTP credentials | ⛔ | Owner authorization and credentials (§0.11) | — |
| §27 | Production launch checklist | ✅ | DEPLOYMENT.md §9 | S29 |

## §29 Excluded features (confirmed absent)

Payments, Stripe, subscriptions, AI analysis, LLM integrations, device command and control, firmware updates, user plugins, CoAP, native apps, Kubernetes, automatic cloud purchasing, mandatory managed databases, mandatory paid maps, unlimited resources, native host installs: ⊘ none present (checked by search of dependencies and source).

## Acceptance criteria per open milestone

Detailed, measurable criteria for each remaining milestone are in ROADMAP.md (S20–S31). A milestone is complete only when every row assigned to it above is ✅, ⛔ (with the blocker documented) or explicitly re-scoped by the owner.
