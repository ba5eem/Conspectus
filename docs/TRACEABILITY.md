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
| 1 | Passwordless email-code sign-in | `apps/api/src/routes/auth.ts` | `integration/auth.test.ts`, `e2e/ui.spec.ts` | ✅ |
| 2 | Create/schedule events, admission control | `apps/api/src/routes/events.ts` | `integration/events.test.ts` | ✅ |
| 3 | Isolated event stack provisioning | `services/orchestrator` | `integration/lifecycle.test.ts`, `unit/specs.test.ts` | ✅ |
| 4 | Custom schema + lat/lon mapping | `packages/shared/src/telemetry.ts`, schema routes | `unit/telemetry.test.ts`, lifecycle | ✅ |
| 5 | Devices: manual, CSV, credentials, revocation | device routes | lifecycle | ✅ |
| 6 | REST ingestion: durable, idempotent, dupes, out-of-order, batches | ingest route, event worker | lifecycle (dupes, batches, out-of-order, auth, window) | ✅ |
| 7 | Live MapLibre map + detail panel | `apps/web/src/MapView.tsx`, `pages/EventPage.tsx` | `e2e/ui.spec.ts` (Playwright), `integration/web.test.ts`, lifecycle `/state` | ✅ |
| 8 | Geofence enter/exit + threshold alert | event worker | lifecycle | ✅ |
| 9 | JSONL + CSV export | export routes | lifecycle | ✅ |
| 10 | Manual + automatic destruction, verified, receipt | orchestrator teardown | lifecycle (manual + automatic expiry), `docs/demo/m1-lifecycle-demo.md` | ✅ |
| 11 | Simulator through the real pipeline | `services/simulator` | lifecycle (simulator), demo | ✅ |
| 12 | Branded landing page | `apps/web/src/pages/Landing.tsx` | `integration/web.test.ts`, `e2e/ui.spec.ts` | ✅ |
| 13 | Automated tests incl. cross-event isolation + lifecycle | `tests/` | `integration/isolation.test.ts`, lifecycle | ✅ |
| 14 | Measured per-event memory, provision and teardown time | lifecycle `MEASUREMENTS`, `scripts/demo-lifecycle.ts` | TESTING.md measurements | ✅ |

## S1: MQTT ingestion

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | `mqtt://` :1883 and `mqtts://` :8883 | `apps/api/src/mqtt.ts`, `compose.yaml`, `scripts/dev-certs.sh` | `integration/mqtt.test.ts` (TLS case) | ✅ |
| 2 | Device auth (slug + token), refusals | `mqtt.ts` authenticate | mqtt.test "rejects bad credentials" | ✅ |
| 3 | Topic ACL, no retain or wildcards | `mqtt.ts` authorizeSubscribe/authorizePublish | mqtt.test "topic ACLs", "isolation" | ✅ |
| 4 | Shared pipeline with REST | `apps/api/src/ingest-core.ts` | mqtt.test "shares the pipeline", full REST suite | ✅ |
| 5 | Ack only after commit; results topic; documented semantics | `mqtt.ts`, ADR 0008 | mqtt.test "QoS 1: PUBACK…" | ✅ |
| 6 | Revoke, rotate and destroy disconnect | `mqtt.ts` sweep | mqtt.test "revoking or rotating", "destroying" | ✅ |
| 7 | Simulator over MQTT | `services/simulator` | mqtt.test "simulator" | ✅ |
| 8 | Automated tests incl. isolation and TLS | `tests/integration/mqtt.test.ts` | 9 tests | ✅ |

## S2: WebSocket ingestion

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | `/api/v1/ingest/<slug>/ws` endpoint, URL in event details | `apps/api/src/ws-ingest.ts`, `routes/events.ts` | websocket.test "exposes the WebSocket URL" | ✅ |
| 2 | Header auth before upgrade; first-frame auth with 5 s timeout | `ws-ingest.ts` preValidation, `authenticate` | websocket.test "refuses bad tokens…", "first-frame auth…" | ✅ |
| 3 | Frame protocol, ping, envelope errors, close codes | `ws-ingest.ts` `handleFrame`, ADR 0009 | websocket.test "browser-style first-frame auth, ping, and envelope errors" | ✅ |
| 4 | Shared pipeline with REST and MQTT | `ingest-core.ts` | websocket.test "shares the pipeline" | ✅ |
| 5 | Ack only after commit, in order; size and pending limits | `ws-ingest.ts` per-connection queue | websocket.test "ack arrives only after…", "pipelined frames…", 1 MiB frame case | ✅ |
| 6 | Revoke, rotate and destroy close connections | `ws-ingest.ts` sweep | websocket.test "revoking or rotating", "destroying" | ✅ |
| 7 | Simulator over WebSocket; UI details | `services/simulator`, `EventPage.tsx` | websocket.test "simulator"; Playwright suite still green | ✅ |
| 8 | Automated tests incl. isolation | `tests/integration/websocket.test.ts` | 11 tests | ✅ |

## S3: Live dashboard push

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Owner-only live socket, Origin check, refusals before upgrade | `apps/api/src/live.ts` | live.test "refuses anonymous, foreign-origin, other users…" | ✅ |
| 2 | Event DB announces changes | `services/event-worker/migrations/0002_live_notify.sql` | live.test "pushes ingestion, worker processing and alerts" | ✅ |
| 3 | Coalesced snapshots, fan-out, same shapes as REST | `live.ts` channel, `routes/research.ts` `loadState`/`loadAlerts` | live.test "initial snapshot…", "coalesces bursts and fans out…" | ✅ |
| 4 | Session end → 4401; event not live → 4409 | `live.ts` tick and flush | live.test "closes with 4401…", "closes with 4409…" | ✅ |
| 5 | Map uses push with polling fallback, live status | `apps/web/src/live.ts`, `EventPage.tsx` | `e2e/ui.spec.ts` (live mode, zero polls while live) | ✅ |
| 6 | Automated tests | `tests/integration/live.test.ts`, `e2e/ui.spec.ts` | 6 + 1 tests | ✅ |

## S4: Traefik routing and TLS

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Traefik in front, no socket; dev ports | `compose.yaml`, `infrastructure/traefik/` | routing.test "serves the app host through Traefik" | ✅ |
| 2 | Event subdomains: ingestion, redirect, 404 elsewhere | `apps/api/src/hosts.ts`, `app.ts` rewriteUrl | routing.test "event host…", "reserved and nested…"; `unit/hosts.test.ts` | ✅ |
| 3 | Wildcard routing and certificate, nothing per event | `traefik/dynamic/dev.yml`, `scripts/dev-certs.sh` | routing.test "HTTPS: trusted wildcard certificate…" | ✅ |
| 4 | TLS for HTTPS/WSS/MQTTS, TLS 1.2+, headers | Traefik entrypoints, TCP router | routing.test HTTPS, WSS/MQTTS; mqtt.test TLS case (via Traefik) | ✅ |
| 5 | Host-only cookie; proxy-only X-Forwarded-For | `routes/auth.ts`, `hosts.ts` ProxyTrust | routing.test "session cookie…"; unit hosts "trusts X-Forwarded-For…" | ✅ |
| 6 | Long-lived connections survive the proxy | `traefik.yml` readTimeout 0 | routing.test "WSS … and MQTTS … stay up past 60 s idle" | ✅ |
| 7 | Production example (DNS-01, HSTS), documented | `infrastructure/traefik/production/`, DEPLOYMENT.md | not validated (no server yet) | ⚠️ prepared |
| 8 | Automated tests through the proxy | `tests/integration/routing.test.ts`, `tests/unit/hosts.test.ts` | 7 + 4 tests | ✅ |

## S5: Historical playback

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Per-message positions, backfill | `event-worker/migrations/0003_history.sql`, `processor.ts` | history.test "tracks…", "migration backfill…" | ✅ |
| 2 | Scrubber, play/pause, speed, range, device filter, test toggle | `apps/web/src/pages/Playback.tsx` | e2e map test (playback part); history.test summary/at with includeTest | ✅ |
| 3 | Positions and trails labelled measured/interpolated/last known/stale | `apps/web/src/playback.ts`, `MapView.tsx` | `unit/playback.test.ts` | ✅ |
| 4 | Values at t, device comparison | `routes/history.ts` `history/at`, comparison table | history.test "state at t…"; e2e values at both ends | ✅ |
| 5 | Alerts and annotations on the timeline | `history/alerts`, `annotations` routes, scrubber ticks | history.test "alerts…", "annotations…"; e2e add annotation | ✅ |
| 6 | Distinct from live | Playback tab, amber banner and markers | e2e banner assertion | ✅ |
| 7 | Bounded, sampled queries | `bounded()` (read-only, 5 s timeout), stride sampling, 60k cap | history.test sampling; validation tests | ✅ |
| 8 | Automated tests | `history.test.ts`, `playback.test.ts`, `e2e/ui.spec.ts` | 7 + 4 + 1 | ✅ |

## S6: Research analytics

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Bounded background runs in the event worker | `event-worker/migrations/0004_analytics.sql`, `src/analytics.ts`, `main.ts`; `routes/analytics.ts` | analytics.test "one active run at a time" | ✅ |
| 2 | Reporting, availability, delays, loss (regular only) | `computeAnalytics` reporting query | analytics.test "reporting, availability, loss…" | ✅ |
| 3 | Field stats, distributions, trends, outliers | per-field queries | analytics.test "movement, battery, field statistics…", "IQR outlier method…" | ✅ |
| 4 | Battery, distance, speed, geofence time, alerts, spatial | movement/battery/geofence/alert/spatial queries | analytics.test "geofence time inside…" | ✅ |
| 5 | Methods, limitations, no fabrication, no AI | `methods`/`limitations` in result; nulls with reasons | analytics.test assertions on notes and nulls | ✅ |
| 6 | Analytics tab, charts, JSON | `pages/Analytics.tsx`, `packages/shared/src/charts.ts` | e2e analytics steps; `unit/charts.test.ts` | ✅ |
| 7 | Automated tests | `analytics.test.ts`, `charts.test.ts`, e2e | 5 + 3 + 1 | ✅ |

## S7: PDF research reports

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Worker-rendered, event-owned storage | `event-worker/migrations/0005_reports.sql`, `src/report.ts`; `routes/reports.ts` | reports.test "generates a report…" | ✅ |
| 2 | Overview, duration, devices, availability, battery | `renderReport` title and device pages | reports.test sections | ✅ |
| 3 | Map with trails and geofences, distance and speed | `trackPlot` (shared charts) | reports.test sections; `unit/charts.test.ts` track plot | ✅ |
| 4 | Charts, statistics, outliers, geofences, alerts, annotations | telemetry and alerts pages | reports.test (alert row, annotation text) | ✅ |
| 5 | Data quality, limitations, methodology, provisional label | data-quality page, banner | reports.test ("PROVISIONAL", silent device, "No AI") | ✅ |
| 6 | Preview and download, owner-only | inline/attachment, Reports tab | reports.test headers and 404s; e2e fetch | ✅ |
| 7 | Automated tests decoding the PDF | `tests/pdf.ts` | 3 + 2 + e2e | ✅ |

## S8: Complete event archive

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | §17 archive layout and formats | `event-worker/src/archive.ts` (Excel removed, ADR 0035) | archive.test "documented layout…", "every message in each telemetry format" | ✅ |
| 2 | Original payloads; no credentials | migration `0006` `payload_text`, `ingest-core.ts`, `exportrows.ts` | archive.test key-order check; credential scan of every file | ✅ |
| 3 | Manifest with checksums and completeness | manifest entry | archive.test recomputes every SHA-256 and size | ✅ |
| 4 | Streaming, bounded memory, beside ingestion | separate worker pool, cursors, chunk sink | `scripts/measure-archive.ts` (50k/120k, peak 86/94 MiB) | ✅ |
| 5 | Owner-only, 24 h expiry, retention, quota, deletion | `routes/archives.ts`, housekeeping | archive.test "expires…, can be deleted, owner-only" | ✅ |
| 6 | Individual GeoJSON export | `routes/research.ts` `export.geojson` | archive.test "individual GeoJSON export" | ✅ |
| 7 | Automated tests | `archive.test.ts`, e2e | 6 + 1 | ✅ |

## S9: LoRaWAN adapters

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | TTN and ChirpStack adapters | `packages/shared/src/lorawan.ts`, `routes/lorawan.ts` | `unit/lorawan.test.ts`; lorawan.test TTN/ChirpStack | ✅ (formats and simulator; not a live network server) |
| 2 | Integration tokens, event-host URL | `integrations` table (migration 0007), `hosts.ts` | lorawan.test "authentication…", "event host…"; `unit/hosts.test.ts` | ✅ |
| 3 | DevEUI matching; unknown or revoked | `devices.dev_eui`, `deviceByDevEui` | lorawan.test registration, "unknown DevEUI…" | ✅ |
| 4 | Network or Cayenne LPP decoding | `decodeCayenneLpp` | unit LPP reference vectors; lorawan.test "built-in Cayenne LPP decoder" | ✅ |
| 5 | Shared pipeline, idempotent retries, radio metadata | `ingest-core` | lorawan.test duplicate on retry, metadata fields | ✅ |
| 6 | Status counters, guide, simulator | Data tab panel, `docs/integrations/lorawan.md`, simulator `--protocol ttn|chirpstack` | lorawan.test simulator; e2e creates an integration | ✅ |
| 7 | Automated tests | `lorawan.test.ts` (unit and integration) | 5 + 8 | ✅ |

## S10: Collaborator roles

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Owner, administrator, observer | `apps/api/src/access.ts`, migration `0002_event_members.sql` | collaborators.test (all) | ✅ |
| 2 | Invite by email, change, revoke; audit | `routes/members.ts` | collaborators.test "owner invites…", "invite validation…" | ✅ |
| 3 | Server-side enforcement, 404/403 | `loadEventFor` in every event route and the live socket | collaborators.test observer matrix, admin limits, strangers | ✅ |
| 4 | Observer read-only, no exports or credentials; revoke closes live | route needs, token prefix hidden, live tick | collaborators.test | ✅ |
| 5 | Shared listing, role-aware UI, Team tab | `routes/events.ts`, `EventPage.tsx` | e2e observer test | ✅ |
| 6 | Automated tests | `collaborators.test.ts`, e2e | 5 + 1 | ✅ |

## S11: Public events and IP allowlists

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Private by default; public read-only events | migration `0003_visibility.sql`, `routes/public.ts`, `PublicEvent.tsx` | public.test "private by default", "public event shows only…"; e2e public page | ✅ |
| 2 | No credentials, config, admin or exports publicly; disclosure | public DTOs, `disclosure()` | public.test (hidden fields, manual locations, redaction, no tokens, member APIs 401) | ✅ |
| 3 | Dashboard and ingestion IP allowlists, separate | `ipallow.ts`, `access.ts`, `resolveLiveEvent(…, ip)` | public.test dashboard denial, ingestion matrix; `unit/ipallow.test.ts` | ✅ |
| 4 | Trusted-proxy client IPs; no blind trust of forwarded headers | Fastify trustProxy (ADR 0011), MQTT PROXY protocol listener | public.test spoofed X-Forwarded-For direct and through Traefik; MQTTS through the proxy | ✅ |
| 5 | Owner-only, validated, audited settings; lockout guard | `PATCH /visibility` | public.test "only the owner changes…" | ✅ |

## S12: Platform administration

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Separate secure admin dashboard, least privilege | `PLATFORM_ADMIN_EMAILS`, `routes/admin.ts` (404 for others), `pages/Admin.tsx` | admin.test "invisible…"; e2e admin | ✅ |
| 2 | Event states, devices, ingestion rate, queue, storage, capacity, health, deletions | `/api/admin/overview`, ingest counters | admin.test "overview…" (no payloads) | ✅ |
| 3 | CPU, memory, disk, network, container consumption | orchestrator `/stats` (read-only, token) | admin.test "resources…" | ✅ |
| 4 | Pause registrations or creation, capacity, quotas, maintenance | `platform_settings`, enforcement in auth, events and onRequest | admin.test settings, maintenance, registrations | ✅ |
| 5 | Suspend accounts; retry provisioning or destruction; manage reservations | admin operations | admin.test suspend, retry, removal | ✅ |
| 6 | Audit of administrative actions; no research data | `audit_log`, no telemetry routes | admin.test audit, payload check | ✅ |
| 7 | Not a Docker management UI | fixed read-only stats only | admin.test (Conspectus containers only, token required) | ✅ |

## S13: Status page and feedback

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Public status page without infrastructure details | `routes/status.ts` (sampler, `/api/status`), `pages/Status.tsx` | status-feedback.test "reports each service…"; e2e status | ✅ |
| 2 | Operator notices and maintenance on the status page | `statusNotice` setting | status-feedback.test "shows operator notices…" | ✅ |
| 3 | Report bugs, features and usability problems | `routes/feedback.ts`, `Feedback.tsx` | status-feedback.test feedback; e2e feedback dialog | ✅ |
| 4 | Optional diagnostics with consent and preview; nothing private attached | strict diagnostics schema, path stripping, preview | status-feedback.test (strict allowlist, stripped paths) | ✅ |
| 5 | Operator review: categorize, track resolution | admin Feedback tab, `PATCH /api/admin/feedback/:id`, audit | status-feedback.test "operators categorize…" | ✅ |

## S14: Public live demo

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Launch Live Demo on the landing page, no registration | `Landing.tsx`, `pages/Demo.tsx` | e2e demo flow | ✅ |
| 2 | Four preconfigured scenarios | `packages/shared/src/demo.ts` | `unit/demo.test.ts` | ✅ |
| 3 | Live telemetry, maps, geofences, alerts, statistics, analytics, playback | demo viewer, `/api/demo/*` | demo.test state, meta, tracks; e2e replay | ✅ |
| 4 | Isolated from researchers; synthetic; quotas; abuse prevention; no per-visitor stacks | `is_demo` events (migration 0006), admission excludes demo, fixed device counts and rates, rate-limited read-only API | demo.test capacity, read-only, no tokens | ✅ |
| 5 | Genuine ingestion with predictable consumption | `apps/api/src/demo.ts` through `ingestMessages` | demo.test "runs a real isolated event…" | ✅ |

## S15: Device groups

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Device groups and membership (incl. CSV) | migration `0008_groups.sql`, `routes/groups.ts`, CSV `group` column | groups.test "CSV upload…", "create, rename…" | ✅ |
| 2 | Group filtering on the map and in playback | `EventPage.tsx` (map chips, colours), `Playback.tsx` | e2e groups | ✅ |
| 3 | Rules targeting devices, groups or all | `alert_rules.target_*`, worker filter | groups.test "alert rules target…" | ✅ |
| 4 | Device and group comparisons | analytics `groups`, Analytics table | groups.test "analytics aggregate groups" | ✅ |
| 5 | Group summaries in reports and archive | `report.ts`, `archive.ts` | covered by report and archive suites | ✅ |

## S16: Event templates

| # | Requirement | Implementation | Test | Status |
|---|---|---|---|---|
| 1 | Built-in starter templates | `packages/shared/src/templates.ts` (from demo scenarios) | templates.test "lists four…", "a built-in template sets up…" | ✅ |
| 2 | Save an event's setup as a template | `routes/templates.ts`, `blueprint.ts` `snapshotBlueprint` | templates.test "saves an event as a template…" | ✅ |
| 3 | Create an event from a template | `POST /api/events` `templateId`, applier after provisioning | templates.test; e2e template picker | ✅ |
| 4 | Privacy and validation | owner-only templates, 404 for others | templates.test "templates are private…" | ✅ |

## S20: Beta limits and lifecycle gaps

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| 3-day live, 100 active devices, one overlapping event per account (server-side) | `routes/events.ts`, `routes/research.ts`, config `beta` | `integration/beta-limits.test.ts` | ✅ |
| Operator per-account quota override | `PUT /api/admin/users/:uid/quota`, control migration 0009 | beta-limits.test | ✅ |
| Per-device and per-event message rate limits (REST 429, WS error frame, MQTT ack-topic error) | `ingest-core.ts` `redisIngestLimiter` | beta-limits.test (REST, WS) | ✅ (MQTT path covered by code review only) |
| Preflight test-data clearing | `POST /api/events/:id/preflight/clear` | beta-limits.test | ✅ |
| Signed, independently verifiable receipts | `packages/shared/src/receipt.ts`, `/api/receipts/*`, docs/deletion-receipts.md | beta-limits.test, `unit/rules.test.ts` | ✅ |
| Crash recovery mid-provisioning and mid-destruction; nothing recreated after destruction | `lease_owner`, `releaseOwnLeases()` | beta-limits.test | ✅ |
| Limits and lifecycle countdown in the UI | `Dashboard.tsx`, `Countdown` | browser check in S26 | 🟢 |

## S21: Alert engine

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| Threshold, condition, offline, dwell, proximity rules | `event-worker/src/rules.ts`, `processor.ts`, event migration 0009 | `integration/alerts.test.ts` | ✅ |
| Severity, persistence, cooldown | `applyOutcome` | alerts.test | ✅ |
| Acknowledge, resolve, current/historical views | `routes/research.ts` | alerts.test | ✅ |
| Enable/disable | `PATCH /rules/:rid` | alerts.test | ✅ |
| Delayed data never raises current alerts | `isDelayed`, historical flag | alerts.test, `unit/rules.test.ts` | ✅ |
| Expected reporting interval → online status | `onlineWindowMs` | alerts.test, unit | ✅ |
| Rule UI for all kinds | `AlertsTab` | browser check in S26 | 🟢 |

## S22: Device onboarding and SDKs

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| Enrollment tokens (limit, expiry, group, revoke, abuse limits) | `routes/onboarding.ts`, event migration 0010 | `integration/onboarding.test.ts` | ✅ |
| QR provisioning without long-lived tokens | `provisioning-codes`, `Connect.tsx` (qrcode) | onboarding.test | ✅ (QR rendering checked in S26) |
| Connectivity ping and diagnostics | `/api/v1/ping`, `noteConnection`, `/connectivity` | onboarding.test | ✅ |
| Per-event connection instructions and OpenAPI + contract test | `Connect.tsx`, `packages/shared/src/openapi.ts` | onboarding.test | ✅ |
| Python SDK (REST, MQTT, SQLite buffer) | `sdk/python` | `docker compose --profile sdk run --rm sdk-python` (7) | ✅ |
| JavaScript SDK (REST, WS, MQTT, file/localStorage buffer) | `sdk/javascript` | `integration/sdk-js.test.ts` (5) | ✅ |
| Examples (cURL, MQTT, ESP32, Arduino, Raspberry Pi, payloads) | `examples/` | `integration/examples.test.ts` (3); firmware not hardware-validated | ✅ / ⚠️ hardware |

## S23: Simulator and setup screens

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| Deterministic scenarios (5 kinds, faults, seeds), shared CLI and platform | `services/simulator/src/scenarios.ts`, CLI `--scenario` | `unit/scenarios.test.ts`, simulations.test (CLI) | ✅ |
| Dashboard simulator through the genuine pipeline, flagged, under quotas | `apps/api/src/simulations.ts`, event migration 0011, `SimulateTab` | `integration/simulations.test.ts`, Playwright simulator flow | ✅ |
| Live inspector | `/inspector`, `InspectorPanel` | `integration/setup.test.ts` | ✅ |
| Creation wizard with capacity check, schema preset, access | `Wizard.tsx`, `/events/capacity-check`, `schema` on create | setup.test, Playwright wizard | ✅ |
| Schema editor (all options, presets, history) | `SchemaTab`, `/schema/versions` | setup.test | ✅ |
| Device panel history, trail, alerts, warnings, visualization | `DeviceHistory`, `FieldValue`, `/devices/:id/series` | setup.test | ✅ |
| Overview and Groups tabs | `OverviewTab`, `GroupsTab` | Playwright simulator flow | ✅ |
| Template location consent (server) and two new built-ins | `routes/templates.ts`, `templates.ts` | templates.test, setup.test | ✅ |

## S24: Map tools

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| Basemaps (streets/light/dark, satellite when configured), terrain/3D, fallback | `MapView.tsx`, `packages/shared/src/mapproviders.ts` | `unit/geo.test.ts` (providers), Playwright map tools (screenshots) | ✅ (satellite ⛔ key) |
| Clustering, icons/colours, altitude labels and 3D columns | `MapView.tsx`, `PATCH /devices/:id`, event migration 0012 | mapfeatures.test, Playwright | ✅ |
| Measure distance/area; polygon, circle, rectangle; markers; routes | `MapTools.tsx`, `packages/shared/src/geo.ts` | unit/geo.test, Playwright | ✅ |
| GeoJSON/KML import as overlays or geofences, validated | `parseImport`, `routes/mapfeatures.ts` | unit/geo.test, mapfeatures.test (adversarial) | ✅ |
| Layers, fit, value filter, Geofences tab | `MapToolbar`, `MapTab`, `GeofencesTab` | Playwright | ✅ |

## S25: Capacity and scheduling

| Requirement | Implementation | Test | Status |
|---|---|---|---|
| Reserved / opportunistic / protection tiers, storage quota | `apps/api/src/capacity.ts` (`tieredIngestLimiter`) | `integration/capacity.test.ts`, beta-limits.test | ✅ (protection thresholds not exercised by a test: they need a 50k backlog) |
| Calendar, alternatives, cancel, confirmation | `/api/capacity/calendar`, events.ts | capacity.test | ✅ |
| Waiting list (offers by email) | control migration 0010, `startWaitlistMatcher` | capacity.test | ✅ |
| Reservation abuse limits | `checkReservationAbuse` | capacity.test | ✅ |
| Operator reservations view | `/api/admin/reservations`, Admin Reservations | browser check in S26 | 🟢 |
| Job workload limits | analytics/reports/archives routes | code review | 🟢 |

## S26: Design and usability

| Deliverable | Implementation | Validation | Status |
|---|---|---|---|
| Visual identity, tokens, typography, colours | `styles.css` tokens, IBM Plex, Logo | screenshots reviewed (ADR 0032) | ✅ (owner's subjective review pending) |
| Commercial landing page + SEO | `Landing.tsx`, meta, robots/sitemap, noindex | `integration/web.test.ts`, Playwright landing | ✅ |
| Map-first dashboard | event shell, lifecycle strip, viewport map | screenshots 3 sizes × 2 themes | ✅ |
| Light and dark themes | `theme.tsx`, tokens, basemap follows theme | screenshots | ✅ |
| Responsive desktop/tablet/mobile | media rules | screenshots | ✅ |
| Onboarding and configuration UX | wizard (errors after attempt), connect panel, calendar placement | Playwright wizard | ✅ |
| Accessible controls | ARIA tablist + keys, skip link, focus, contrast | axe on 5 pages: 0 serious/critical | ✅ |
