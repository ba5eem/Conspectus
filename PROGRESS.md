# Progress

**Current milestone:** iOS guest app I0–I5 (SPEC §0.15, ADR 0040). I0 (#44), I1 (#45), I2 (#46) merged and deployed (672ce00); owner signed in on their iPhone. I2b (#47) and the owner's fixes (#48) merged.
**Next task:** I5: app submitted to App Store review (2026-12-05; "Conspectus by Cyclebyte", Apple ID 6843213993). I4 (#53), the website app section (#54, hidden) and "free" wording (#52) are merged and deployed (ed2568d). On approval: merge the draft PR that sets IOS_APP_ID and deploy. Website reference version: tag site-v1.
**Also open:** load benchmark on the Droplet (scripts/bench.sh needs a plan for 1 vCPU); owner opens registration when ready.
**Audit batch (2026-12-07):** owner asked to resolve and close issues #56–#79 (audit CX-01…CX-24); that request authorizes pushing branch `main-md84x1` and PR #80 under §0.12. All 24 fixed in commits with `Fixes #n` lines. New ADRs 0043 (security release gate), 0044 (participant privacy), 0045 (public alerts/caching), 0046 (firewall defaults). Next: full suite, CI green on PR #80, merge. iOS (#59, #76) is validated only by the CI macOS job; on-device checks are listed in apps/ios/README.md.
**Working mode (§0.12):** local commits only, no pushes or PRs; validate with `docker compose run --rm test` (rebuild first: source is baked into the image; typecheck fast path `docker compose run --rm tools npx tsc -p tsconfig.json`). Visual harness: TESTING.md.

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

### 2026-12-01: S3 live dashboard push (PR s3-live-dashboard-push)
- Owner chose live dashboard push. Event-DB statement triggers NOTIFY `cx_changed`; the API LISTENs per event while dashboards are open and pushes debounced snapshots over `GET /api/events/:id/live` (ADR 0010, supersedes polling in ADR 0006).
- Owner session plus Origin check; 5 s session/ownership re-check; 4401/4409 closes; per-event and global limits.
- Web: `useLiveState` hook, polling only while disconnected, live status indicator.
- Tests: 74/74 Vitest (6 new), 3/3 Playwright (map test now asserts push with no polling).

### 2026-12-01: S4 Traefik routing and TLS (PR s4-traefik-routing-tls)
- Owner chose Traefik routing and TLS. Traefik v3.6.25 (file provider, no socket, non-root, read-only) in front of the API: HTTP :8080, HTTPS :8443, MQTTS :8883 (TCP router to the broker). ADR 0011.
- Event subdomains via Fastify `rewriteUrl` (`hosts.ts`): ingestion and a dashboard redirect only. `/app/e/<slug>` owner lookup. Event URLs derived from `PUBLIC_BASE_URL`.
- `scripts/dev-certs.sh` now makes a local CA and a wildcard server cert. Traefik timeouts raised for long-lived WS/MQTT (verified > 65 s idle). Proxy-only X-Forwarded-For trust.
- Production example config (DNS-01, HSTS; switched from DigitalOcean to Azure DNS after the owner's hosting decision) in `infrastructure/traefik/production/`, documented, not validated.
- Tests: 85/85 Vitest (11 new), 3/3 Playwright.

### 2026-12-01: owner decision, Azure hosting
- Production will run on Azure, not DigitalOcean. Recorded as SPEC §0.11. DEPLOYMENT.md and the production Traefik example now use Azure DNS for DNS-01 (managed identity preferred).

### 2026-12-01: S5 historical playback (PR s5-historical-playback)
- Owner chose playback, analytics and PDF reports (S5–S7). S5: per-message positions (event migration 0003 plus backfill), owner-only bounded history API, Playback tab with scrubber, speeds, range, device filter, labelled positions, trails, comparison table, alerts and annotations. ADR 0012.
- Tests: 96/96 Vitest (11 new), 3/3 Playwright (map test extended through playback).

### 2026-12-01: S6 research analytics (PR s6-analytics)
- On-request analytics runs computed by the event worker after the telemetry backlog (event migration 0004), in one read-only snapshot with 30 s statement timeouts. Results carry methods and limitations. ADR 0013.
- Analytics tab (tiles, device table, availability, field stats, trend, histogram, alerts, geofences, heatmap, outliers, methods and limitations) and JSON download. Shared dependency-free SVG charts (palette validated).
- Tests: 104/104 Vitest (8 new), 3/3 Playwright. One unexplained local full-suite failure (all lifecycle tests) that didn't recur on two reruns; recorded in the handoff.

### 2026-12-01: S7 PDF research reports (PR s7-pdf-reports)
- Reports rendered by the event worker with pdfkit and svg-to-pdfkit (event migration 0005), stored in the event DB (latest 5), served owner-only inline or as a download. Reports tab. ADR 0014.
- Visual review of rendered pages found two layout bugs, both fixed: footer-induced extra pages (21 down to 7) and stepped table headers. Chart axes now use the event's time zone.
- Tests: 109/109 Vitest (5 new), 3/3 Playwright (generates a report and fetches the PDF).

### 2026-12-01: S8 complete event archive (PR s8-event-archive)
- Event worker streams the §17 archive (JSONL with original payloads, CSV, Excel, Parquet, GeoJSON, config, schemas, devices, geofences, alerts, annotations, analytics, report, charts, diagnostics, README, manifest with SHA-256) into 1 MiB chunks in the event DB, on its own pool beside processing. Owner download for 24 h, keep 2, 512 MiB quota. ADR 0015.
- Original payload text stored at ingestion (event migration 0006). New individual GeoJSON export.
- Measured 50k and 120k messages: 20 s and 24 s, worker peak 86 and 94 MiB.
- Tests: 115/115 Vitest (6 new), 3/3 Playwright (builds and downloads an archive).

### 2026-12-01: S9 LoRaWAN adapters (PR s9-lorawan)
- The Things Stack v3 and ChirpStack v4 webhook adapters (pure, shared), integration tokens and DevEUI devices (event migration 0007), built-in Cayenne LPP decoder, radio metadata, status counters, Data-tab panel with setup steps, simulator `--protocol ttn|chirpstack`, guide `docs/integrations/lorawan.md`. ADR 0016.
- Validated against documented formats and the simulator; not yet against a live network server.
- Tests: 128/128 Vitest (13 new), 3/3 Playwright (creates a LoRaWAN integration).

### 2026-12-01: S10 collaborator roles (PR s10-collaborators)
- `event_members` (control migration 0002), one access check (`access.ts`) used by every event route and the live socket, team API (invite by email with notification, role change, revoke, audit log), role-aware UI and Team tab. ADR 0017.
- Tests: 133 Vitest (5 new) and 4/4 Playwright (new observer test). Full local run: 132/133. The automatic-expiry lifecycle test hit the default 30 s per-test timeout while waiting up to 90 s for expiry (a test bug that likely also explains the earlier one-off lifecycle failure). Its timeout now matches its wait; the lifecycle file passes 11/11.
- Local provisioning was slow during this run (5–38 s) because of host load (Spotlight indexing). CI shows 7.5 s (S1) and 8.4 s (S9), so there's no regression.

### 2026-12-01: S11 public events and IP allowlists (PR s11-public-events)
- Owner chose "public and admin"; scope check answered "do all four" (S11–S14).
- Control migration 0003: visibility, public settings, dashboard and ingestion CIDRs. Public API and page with disclosure. Allowlists enforced in `loadEventFor`, `resolveLiveEvent` (REST, WebSocket, MQTT, LoRaWAN). MQTT PROXY-protocol listener behind Traefik. Settings UI. ADR 0018.
- Tests: 141/141 Vitest (8 new) and 5/5 Playwright. Two earlier local runs failed only because I had two full suites running at once, competing for the two-event capacity.

### 2026-12-01: S12 platform admin (PR s12-platform-admin)
- Control migration 0004 (`platform_settings`, user suspension). Admin API and dashboard, orchestrator read-only `/stats`, ingestion counters, maintenance hook, registration and creation pauses, capacity override and quota, account suspension, retry and remove operations, audit. ADR 0019.
- Fixed during the work: double-encoded settings values, and a blocking `docker system df`.
- Tests: 150 Vitest (9 new) and 6/6 Playwright. In the full local run, the lifecycle file failed because the host was loaded and provisioning exceeded the 30 s per-test default. The whole file now uses a 180 s limit and passes 11/11; CI covers the rest.

### 2026-12-01: S13 status page and feedback (PR s13-status-feedback)
- Control migration 0005 (`status_samples`, `feedback`). Per-minute sampler, public `/api/status` and `/status`, operator status notice; feedback dialog with consented diagnostics preview, strict server allowlist, operator email for bugs, admin triage and audit. ADR 0020.
- Tests: 154 Vitest (4 new), 7/7 Playwright. The full local run passed 153/154. Provisioning took 83 s under host load (load average about 6), so the expiry test's 15 s event expired before it went live. That test's window is now 60 s; CI verifies.

## Disk

`docker system df` on 2026-12-01 (end of M1): about 22 GB of images, mostly from other projects (untouched). Conspectus: app 331 MB, postgis 702 MB, e2e 2.8 GB (optional). Dangling Conspectus layers removed by label filter. No disk pressure.

## Blockers

None.

### 2026-12-01: S14 public live demo (PR s14-public-demo)
- Control migration 0006 (`is_demo`, `demo_scenario`). Four deterministic synthetic scenarios; API demo manager feeding them through the genuine ingestion core into shared isolated stacks (operator-enabled, default off, outside researcher capacity); read-only, rate-limited demo API; Launch live demo, scenario list and viewer with replay. ADR 0021, group handoff `docs/HANDOFF-PUBLIC-ADMIN.md`.
- Tests: 159/159 Vitest (5 new), 8/8 Playwright (new live demo flow).

### 2026-12-01: S15 device groups (PR s15-device-groups)
- Event migration 0008 (groups, membership, rule targets, change triggers); groups API; CSV `group` column; map chips and colours; playback chips; rule target selector; analytics group aggregates and table; report table; archive `device-groups.json`. ADR 0022.
- Tests: 164/164 Vitest (5 new), 9/9 Playwright (new device groups flow).

### 2026-12-01: S16 event templates (PR s16-event-templates)
- Control migration 0007 (`event_templates`, event template columns). Shared blueprint schema with built-in starters from the demo scenarios; save as template; create from template; post-provisioning applier; demo reuses `applyBlueprint`. ADR 0023.
- Tests: 168/168 Vitest (4 new), 10/10 Playwright (new template picker).

### 2026-12-01: S17 installable app (PR s17-pwa)
- Manifest, icons, a service worker that caches only the shell (never the API), an offline page, the Install button and caching headers. ADR 0024; group handoff `docs/HANDOFF-RESEARCHER-FEATURES.md`.
- Tests: 171/171 Vitest (3 new), 11/11 Playwright (service worker registration, control, precache). Playwright can't simulate offline for service-worker fetches; noted in the handoff.

### 2026-12-02: S18 Prometheus and Grafana (PR s18-prometheus-grafana)
- Owner chose Prometheus and Grafana. Dependency-free metrics registry (`packages/shared/src/metrics.ts`); internal `/metrics` on the API (:9464), orchestrator (:3001) and Traefik (:8082). Labels are route patterns, protocols, results, states and components only.
- `monitoring` profile: Prometheus v3.16 (7 d / 512 MB, 8 alert rules) and Grafana 13.2 (provisioned datasource and overview dashboard, no anonymous access). ADR 0025.
- Found and fixed while building it: Grafana `-slim` lacks the Prometheus plugin; Grafana 13 drops panels after expanded rows; Grafana hit its 128 PID / 256 MiB limits (now 256 PIDs, 320 MiB, `GOMEMLIMIT=200MiB`); first-increment invisibility for `rate()` (zero-initialised series).
- Tests: 180 Vitest passed (4 monitoring tests skip in the default run), monitoring smoke test 4/4, 11/11 Playwright. Monitoring adds about 300 MiB when running.

### 2026-12-02: S19 requirements gap analysis (branch s19-requirements-audit, not pushed)
- Compared the original spec with code, tests, ROADMAP, PROGRESS and ADRs; no code changed, no tests re-run.
- Defects found: 31-day live window (beta: 3), no 100-device cap, unlimited events per account by default, no ingestion rate limit, rule enable/disable not exposed, late data can raise current alerts.
- Proposed milestones S20–S31 in `docs/GAP-ANALYSIS.md`.

### 2026-12-02: S20 beta limits and lifecycle gaps (local commit)
- Server-side free-beta limits: 72 h live, 100 active devices (locked count), one overlapping event per account (later reservations allowed), operator per-account quota override. Basic message rate limits (300 per device / 3000 per event per 10 s) in `ingest-core` for every protocol. Preflight test-data clearing. Ed25519-signed deletion receipts with a public key and a verification guide. Orchestrator lease owner: a restarted orchestrator releases its own interrupted leases (recovery in seconds instead of 3 min). Countdown and limits in the UI. ADR 0026.
- Found and fixed: Traefik at its 96 MiB limit had a failing health check (blocked `run test`); now 160 MiB with GOMEMLIMIT.
- Tests updated where one account held two overlapping events (now a second account, or the quota override).
- Full suite before the test fixes: 159 passed, 1 failed + 3 suites failed (all the per-account limit, fixed). Targeted reruns after fixes: all affected files pass (see S21 entry).

### 2026-12-02: S21 alert engine (local commit)
- Rule kinds threshold, condition, offline, dwell, proximity; severity; persistence; cooldown; acknowledge/resolve; enable/disable; historical alerts from delayed data; per-device expected intervals and online windows. Backward compatible with kind-less threshold rules. ADR 0027.
- Tests: alerts.test 11/11 on first run; rules unit 6/6; reruns of beta-limits, mqtt, websocket, lorawan, admin, groups, lifecycle, history, analytics, archive, live, public, demo, templates and unit suites all green (161 tests). Browser (Playwright) suite not yet rerun: scheduled with S23/S26 UI work.

### 2026-12-02: S22 device onboarding and SDKs (local commit)
- Enrollment tokens and QR provisioning codes, `/api/v1/ping`, per-device diagnostics (incl. rotated tokens), refused-connection log, per-event OpenAPI with a contract test, Connect panel (snippets, tokens, QR, failures), Diagnose button. Python SDK (stdlib, SQLite, optional MQTT) and JavaScript SDK (HTTP/WS/MQTT, file/localStorage). Examples: cURL, mosquitto (both executed by tests), ESP32, Arduino, Raspberry Pi (not hardware-validated), payloads. Device guide `docs/integrations/devices.md`. ADR 0028.
- Found and fixed: SDK batches larger than the per-device allowance could never succeed (now shrink to `limitPer10s`); diagnostics couldn't tell a rotated token from an unknown one (previous hash kept for diagnostics only).
- Tests: onboarding 6/6, sdk-js 5/5, examples 3/3, Python SDK 7/7.
- Note: `npm audit` reports 12 advisories in the dependency tree (5 moderate, 5 high, 2 critical): triage in S28.

### 2026-12-02: S23 simulator and setup screens (local commits)
- Deterministic scenario generator shared by the CLI (`--scenario`, `--seed`) and a dashboard simulator (API runner, event-DB state, flagged devices, quotas apply, pause/resume/stop deliver buffered data). Live inspector, 6-step creation wizard with capacity check, schema form editor with presets and history, device panel history/trail/alerts/warnings/visualization, Overview and Groups tabs, GPS-tracking and weather-station templates, server-enforced template location consent (was missing). ADR 0029.
- Tests: simulations 4/4, setup 5/5, scenarios unit 4/4, templates updated (six built-ins, consent), Playwright 12/12 (new wizard test, template test updated for the wizard). New Playwright simulator test written; runs with the S26 visual pass.

### 2026-12-02: S24 map tools (local commit)
- MapView rebuilt on the same props: base styles (OpenFreeMap streets/light/dark; satellite when configured), offline-grid fallback, clustering, SDF device icons and colours, altitude labels and 3D columns, terrain (keyless AWS terrain tiles in dev). Map toolbar: layers, fit, distance/area, polygon/circle/rectangle geofences, markers, routes, GeoJSON/KML import (browser parse + API validation). Geofences tab (rename, disable), value filter, `map_features`, device PATCH. ADR 0030, docs/map-providers.md.
- Found and fixed in browser tests: leaving the Map tab crashed the page (toolbar cleanup touched the removed map); toolbar labels inherited the column layout; labels were unreadable on the dark basemap.
- Tests: geo unit 8/8, mapfeatures 5/5, Playwright map-tools and live-map flows pass; screenshots reviewed (2D dark basemap; 3D terrain and altitude).

### 2026-12-02: S25 capacity and scheduling (local commit)
- Tiered ingestion allowance (reserved from expected devices × rate; opportunistic while environments are free; protection on backlog/disk; 503 pause), per-event storage quota (507), calendar, alternatives on refusal, confirmation/cancellation emails, `POST /cancel`, waiting list (offers by email, no holds), reservation abuse limits (90-day horizon, 3 future, 5 cancellations/30 d), per-event job limits, operator reservations view. ADR 0031.
- Found and fixed: cancelled never-provisioned reservations kept holding capacity until destroyed; the limiter fetched orchestrator stats on the ingestion path (latency spike; live-push test 1755 ms > 1500 ms), now refreshed in the background.
- Full suite before the latency fix: 247 passed, 1 failed (that latency test), 4 skipped (monitoring). After the fix the affected files (live, capacity, web, events, beta-limits) pass. Tests updated for deliberate changes: 90-day horizon, page title, per-run accounts.

### 2026-12-02: S26 design and usability (local commit)
- Design tokens, IBM Plex Sans/Mono (self-hosted), light/dark themes with a toggle (basemap follows), dark instrument-bar header, lifecycle strip, accessible tablist, skip link, new landing page with all spec sections and a product figure, SEO metadata, generated robots.txt/sitemap, noindex on private routes. Visual harness + axe (`tests/e2e/visual.spec.ts`). ADR 0032.
- Passes: 1 full + 2 corrective (owner limit). Fixed from screenshots: phone COP not stacking, header overflow, tablet form over-stacking, wizard errors before input, greyed calendar, dashboard balance, alert severity/time zone in the map panel, severity sorting, allowance layout, dark gauge; basemap not following the selected style when provider config arrived late (functional bug). Axe: 8 → 0 serious/critical.
- Tests: Playwright 14/14 functional (tab locators updated to role "tab" for the new tablist; admin section buttons unchanged), visual 7/7 with 0 serious/critical axe violations; integration web/capacity/live re-run green after S26 server changes.
- Test hygiene: the visual harness now destroys its event; interrupted runs can leave live events that fill the two-environment capacity.

### 2026-12-02: S27 benchmarks (local commits, branch s27-benchmarks merged into main)
- k6 2.4.0 profile `bench`, `tests/performance/{load.js,driver.ts}`, `scripts/bench.sh`: 9 workloads (100 devices at 5 s and 1 s, 20 dashboards, two events, demo alongside, bursts, WebSocket reconnect storm, 100k-message history with playback readers, report + archive + analytics + downloads) and provisioning trials under CPU, ingestion, I/O and memory load. Results in TESTING.md, labelled local. ADR 0033.
- Provisioning root cause: disk I/O contention (fsync-bound initdb: 24–53 s with two writers). Fixed polling latency and serial worker start: 4.9 s → 1.5–3.7 s.
- Defects found and fixed: Playback 413 for ~100-device events; event DB backend OOM-killed under concurrent jobs and exports (whole-table hull → per-device hulls, parallel workers off, DB 256 MiB); worker OOM-killed by a report or archive for 100 devices (report waits for archive, worker 256 MiB).
- Capacity defaults justified (ADR 0033); 4 GiB storage quota ≈ 4M messages (100 devices: ~11 h at 1 s, ~2.3 days at 5 s).
- Tests: full suite 250 passed, 1 failed (admin overview test assumed `active`; now accepts preflight, rerun green with history/analytics/reports/archive/lifecycle 41/41), 4 skipped (monitoring); Playwright 14 passed, 7 skipped (visual, opt-in); unit 67/67 incl. the new track budget test.
- Open: one unreproduced 11-minute stall of an event's DB connections in the API (1 of 3 history smoke runs); history reads saturate the event DB's single CPU under 10 continuous readers.

### 2026-12-02: S27 follow-up (local commits, branch s27-followup merged into main)
- Product tiers (control migration 0011, `packages/shared/src/tiers.ts`): free and demo limited to one reading per device every 10 s by measurement time (9 s tolerance), configurable; professional/enterprise "coming soon" without limits; operator-only internal tier and admin endpoint. Interval validation with pricing links (events, devices, CSV, simulations); defaults 10 s (wizard, simulator, ESP32, demo feed). Public `/pricing` page. Reserved rate = live × 3 (min 100). ADR 0034.
- Full free-tier event measured (2.59 M readings, 1.72 GB, fits 4 GiB quota). Fixed: Playback summary timed out (500); inspector/diagnostics >5 min (event migration 0013); Playback starving ingestion (separate ingest/read pools, one heavy history query per event, cached accepted count); my own first interval check (EXISTS, 5 s/request) caught by the benchmark; live snapshots throttled to 1/s (browser 20 → 36 fps).
- Stall: not reproduced (sequence, load, network churn). Safeguards: keepalive 15 s + API sysctls, pool watchdog with logging, metrics and recycling.
- Browser map benchmark (`tests/e2e/map-perf.spec.ts`, PERF=1): 100 devices, stable heap, numbers in TESTING.md.
- Tests: full suite 254 passed, 4 skipped (monitoring); Playwright 14 passed, 8 skipped (visual + map-perf opt-in). Test updates for deliberate changes: dense-data tests run on the internal tier; 5 s intervals → 10 s; reserved-rate expectations.
- Open: analytics, report and archive fail at full free-tier size (DB memory; scope check offered); worker crashes on a postgres.js 3.4.10 teardown bug when its DB connection is reset (4.x upgrade belongs to S28).

### 2026-12-02: background jobs at full free-tier scale; Excel removed (owner-approved scope check)
- Analytics, PDF reports and the complete archive now work on the 2.59 M-reading free-tier event with live ingestion running: 60 s / 60 s / 530 s, archive 217 MiB, no OOM, ingestion p99 37 ms. ADR 0035.
- Root causes (measured): worker migrations left an 81 MiB backend for the worker's lifetime; in-database convex hull of every position (OOM by itself); two heavy backends at once; 150k-point report figure (worker 190 MiB, call-stack overflow); array_agg/DISTINCT; full sorts for ordered exports; jobs blocking processing.
- Fixes: short-lived connections for migrations and each heavy job; one heavy job at a time in the background; streaming exact hull; index lookups for battery; figure point budget; event migration 0014 (measured_at, id) for sort-free exports; archive quota 768 MiB from measurement. Memory limits, CPU limits and query limits unchanged.
- Native Excel removed (SPEC §0.13): writer, archive file, manifest field, UI and spec mentions. Pricing page restored to full research functionality.
- Tests: full suite 257 passed, 4 skipped (monitoring); unit 73/73 (new: hull, 200k-point chart, figure budget); Playwright 14 passed, 8 skipped (opt-in).
- Open: dashboard updates can lag up to ~16 s while a heavy query holds the event database CPU (ingestion unaffected).

### 2026-12-03: S28 security hardening (branch s28-security-hardening, merged into local main)
- Dependency triage: all 12 advisories fixed by upgrades (`@fastify/static` 11, `nodemailer` 10, `zod` 4, `dockerode` 5, `postgres` 4 — also fixes the 3.4.10 teardown crash —, `vitest` 5, `@playwright/test` 1.65.2 with matching e2e base). `npm audit`: 0.
- `runtime` Docker target: production dependencies only, npm/npx/corepack removed, `apk upgrade`. Trivy: 24 HIGH/CRITICAL on the first scan → 0. CycloneDX SBOM. `scripts/security-scan.sh` (npm audit, Trivy image + repo config/secrets, hadolint, shellcheck, compose config), CI `security` job report-only.
- Threat model `docs/THREAT-MODEL.md` (assets, actors, boundaries, STRIDE per surface, crypto-erasure, logs, caches, operator vs host-admin visibility, accepted risks). ADR 0036 incl. the socket-proxy decision (generic proxy rejected; validating proxy / authz plugin / rootless Docker recorded as options).
- Adversarial suite `tests/integration/adversarial.test.ts` (7): proto pollution, malformed/deep/hostile JSON, SQL/markup strings, oversized bodies/batches/WS frames, XXE, CSV formulas, invalid geometry imports, log hygiene. Unit `security.test.ts` (chart SVG escaping, nesting guard).
- Defects found and fixed: deeply nested JSON crashed ingestion with a 500 (stack overflow storing the rejected payload) → refused above 32 levels on every protocol; CSV formula neutralization exempted `-2+3`.
- Template location consent: already enforced server-side since S23 (templates.test).
- Tests: full suite 269 passed, 4 skipped (monitoring); Playwright 14 passed, 8 skipped (opt-in); typecheck clean.
- Interruptions: Docker Desktop died mid-e2e (host load ~30); the leftover events were destroyed via the admin API. A later map-tools e2e failure was the app's disk protection (Docker VM below 5% free during the e2e image build), not a code defect; removed dangling Conspectus images and the Trivy cache volume (6.7 GB free now).

## Disk (2026-12-03)

Docker VM: 58 GB, 6.7 GB free (88% used). Most usage is other projects' images (untouched). Conspectus: app 625 MB, postgis 702 MB, e2e 3.07 GB. Below 5% free the app pauses ingestion by design, which breaks tests — keep an eye on it.

### 2026-12-03: S29 Azure deployment preparation (branch s29-azure-deployment, merged into local main)
- `compose.production.yaml`: runtime image built on the VM (`CONSPECTUS_VERSION`), no dev services, only Traefik publishes 80/443/8883, required secrets (`${VAR:?}`), restart policies, memory/CPU/PID limits, log rotation, pinned images, optional monitoring (loopback) and a `backup` job. `scripts/check-production-compose.ts` enforces this (dev compose: 33 violations, as intended).
- `.env.production.example`, docs/SECRETS.md (generation, rotation, leak/loss impact). SMTP TLS + auth for production (`apps/api/src/mail.ts`, unit test).
- Terraform (Azure: RG, VNet, NSG, static IP, B2s Ubuntu 24.04 VM with managed identity, DNS zone + apex/wildcard, DNS Zone Contributor on the zone): fmt + validate pass; never planned or applied. Ansible (updates, unattended upgrades, Docker from its apt repo, ufw, SSH hardening, host directories, backup timer): syntax check passes. `scripts/infra-validate.sh`.
- Backups: control plane only, daily pg_dump verified before keeping, 14-day retention, restore drill into a network-less container; docs/BACKUPS.md incl. the reconcile-removes-unknown-stacks warning for older restores.
- DEPLOYMENT.md rewritten as a runbook: infrastructure, DNS delegation, VM prep, first deploy, smoke test, upgrade/rollback, troubleshooting, costs, launch checklist, owner-only requirements. ADR 0037.
- Validation: full suite on the production runtime image (`tests/compose.runtime.yaml`, migrate/API/orchestrator/event workers): 271 passed, 4 skipped. Local production boot (`scripts/production-smoke.sh`): 13 checks (redirect, TLS, HSTS/headers, web app, status, event-host isolation, sniStrict, TLS 1.1 refused, MQTTS, exposure, non-root/read-only, no npm, dev key refused) + backup + restore drill, all pass. CI jobs added (infra validation, production smoke, runtime-image suite); not run on GitHub (no pushes).
- Found and fixed by the boot test: Valkey couldn't start with all capabilities dropped (entrypoint switches users) → runs directly as uid 999.
- Not validated (owner): Azure resources, DNS delegation, Let's Encrypt issuance, SMTP delivery, VM performance.

### 2026-12-03: S29b DigitalOcean deployment (live) — branch s29b-digitalocean, PR #22
- Owner moved production to one DigitalOcean Droplet (Premium Intel, 1 vCPU / 2 GiB / 70 GB, sfo2, ~$16/month; SPEC §0.14, ADR 0038). Owner created the Droplet, DNS and Resend; owner entered every secret on the server through `scripts/set-secret.sh`.
- Ansible run from the Mac: deploy user, swap, Docker, ufw, SSH hardening, backup timer. Root and password login refused (checked). The ufw SSH rate limit locked out a connection-per-task run; Ansible now uses one persistent connection.
- DNS incident: the domain's name servers were changed instead of adding NS records for the subdomain, taking every other cyclebyte.dev record offline; diagnosed with dig and reverted by the owner, then subdomain-only delegation.
- Deployed: images built on the Droplet (2 min 9 s), registration paused before first exposure, `MAX_CONCURRENT_EVENTS=1`. Live at https://conspectus.cyclebyte.dev.
- Wildcard certificate: two defects found only on the real server and fixed (router-level `domains`; DNS-01 fixed 90 s delay instead of lego's propagation check). Apex, event subdomains and MQTTS 8883 all serve the Let's Encrypt certificate (checked from the Mac).
- Terraform rewritten for DigitalOcean (validate passes; import instructions for the console-created resources). DEPLOYMENT.md rewritten from what was actually done; SECRETS, BACKUPS, THREAT-MODEL updated.
- Pushed with the owner's approval as PR #22 (gitleaks clean). Auto-merge isn't possible without required checks on main (owner setting).

### 2026-12-03: S30 portfolio and packages (branch s30-portfolio, local)
- README rewritten as a portfolio page: screenshots, Mermaid architecture, lifecycle and deployment diagrams, measured numbers labelled by source, security model, stack, packages, how it was built with an AI agent. docs/CASE-STUDY.md (decisions, failures and root causes, working with the agent, interview questions). docs/PACKAGES.md (publication steps; nothing published).
- `services/simulator` made standalone (package.json, Dockerfile, README, LICENSE): image built from the folder alone, runs over HTTP, WebSocket and MQTT against a local stack, all accepted. SDK and examples READMEs gained Docker usage; both SDKs installed alone in clean containers and run against the public deployment; public MQTTS handshake checked with the stock mosquitto image.
- Found and fixed: the Python SDK integration tests had been failing since the S27 free-tier interval (dense data on the free tier; CI never ran them). They now use the internal tier like the JS tests: 7/7. CI now runs them.
- Tests: typecheck clean; unit + simulator + examples + JS SDK 90/90; Python SDK 7/7.

### 2026-12-03: S32 public website pages (branch s32-website)
- Owner request: about, use cases, docs, engineering, technology, benchmarks, security, privacy, terms (free beta), Hire Baseem and contact pages in the existing design, plus footer sections Product / Developers / Company / Legal. Primary nav: use cases, pricing, docs, demo, about. ADR 0039.
- `packages/shared/src/site.ts`: one metadata list; the API injects title, description, Open Graph and canonical into index.html per route and generates sitemap.xml and robots.txt from it. Pages are one lazy chunk (~120 KB).
- Theme-aware SVG diagrams (architecture, lifecycle, ingestion flow, isolation, deployment, capacity) and HTML bar charts with data tables; numbers only from TESTING.md and ADRs, labelled local vs production.
- Owner facts used: SPEC §1 origin (university researchers), GitHub profile (bio, Cyclebyte, two 2018 hackathon placements), links given by the owner. baseem.dev and cyclebyte.dev didn't resolve from the fetcher (linked as given). No email address exists in the project, so contact uses LinkedIn, GitHub issues, Security Advisories and in-app feedback.
- Privacy and terms are drafts with "Owner review" markers (operator legal identity, governing law, liability, minimum age); no compliance claimed; no self-service account deletion exists (by request).
- Tests: site.test.ts 5/5; site.spec.ts 10/10 (render, 390 px overflow, client-side navigation, axe light and dark, 72 screenshots reviewed). Found and fixed in review: colour-only links in cards, phone-width overflow (bands, inline code, chart labels), stats label order, diagram label collisions.
- Full suite: 277 passed, 4 skipped (monitoring), 0 failed.
- 2026-12-03: owner reviewed and approved the privacy page; draft banner replaced by a plain notice (not lawyer-reviewed, no compliance claim). Terms still have open owner-review items.
- 2026-12-03: owner reviewed the terms: shortened to six sections, no address or age rules, strong no-warranty/limitation-of-liability/indemnity; owner-review markers removed.

### 2026-12-03: S31 live acceptance on production
- `scripts/live-acceptance.ts` against https://conspectus.cyclebyte.dev with the owner's session: 19/19 passed. Provisioning 8.5 s (orchestrator), teardown 0.55 s with 7 verified steps, report 2.8 s, archive 2.8 s. Numbers on /benchmarks, TESTING.md, README (labelled DigitalOcean, one run, tiny dataset).
- Script defects fixed: production refuses `preflightSeconds` (dev-only) → `preflightDays: 0`; readings now stamped after the event start; refusal bodies printed. Creating a test session directly in the production DB was blocked by the permission classifier, so the owner ran the script.
- test-001 destroyed by the owner; registration still paused (owner's switch).

### 2026-12-03: GitHub issues #24–#36, example calendar, flaky tests (PRs #38–#43)
- Wizard and calendar UX, Venice default, device pop-up, drone search exercise, landing redesign, example availability calendar (#28). Deployed to the Droplet (9c1cb7f).
- Fixed two timing-dependent CI tests (groups alert read order; WebSocket oversized-frame close code 1006/1009).

### 2026-12-03: I0 iOS app foundation (branch ios-i0-foundation)
- Owner approved a native iPhone guest app (watch an invited event; opt in to share location). ADR 0040, SPEC §0.15, ROADMAP I0–I5. Docker rule lifted for the app only.
- `apps/ios`: SwiftUI app shell (welcome screen, theme matching the website in light and dark, logo), App Store icon rendered from the logo geometry (opaque 1024 px), `ConspectusKit` package (server config, API error decoding), committed Xcode project with synchronized folders and a shared scheme, `Base.xcconfig` + git-ignored `Local.xcconfig` for the Team ID.
- Tests: `swift test` 6/6; `xcodebuild test` on the iPhone 17e simulator (iOS 27.2, Xcode 27.2) 1/1; screenshots checked in both themes. CI job `ios` on macos-15 added.

### 2026-12-04: I1 sign-in and account (branch ios-i1-signin)
- Server: app sessions (`client: "app"` on verify → bearer token, 30 days; cookie or bearer accepted everywhere, including live push); `POST /api/account/delete` (email retyped; refused while owning open events; deletes outright, or anonymizes when past events/receipts refer to the account; audit log entries keep no email). Control migration 0012 (`users.deleted_at`). Website Account page (`/app/account`, linked from the email in the header; "Account" on phones). Privacy notice updated for self-service deletion.
- App: `APIClient`, `AuthService`, Keychain token store with in-memory fallback; welcome → email → code → home; Account sheet with sign out and delete; debug server picker; debug-only ATS exception for `*.localhost`.
- Tests: integration account 6/6 (+ auth 4/4); e2e account 1/1 with axe; ConspectusKit 13/13; app unit 1/1; iOS UI end-to-end 2/2 against the local stack (sign in, relaunch stays signed in, sign out, wrong code, delete account); screenshots reviewed in dark.

### 2026-12-04: I2 watch an event (branch ios-i2-watch)
- ConspectusKit: event, live state, device, alert, schema and geofence models; `EventsService`; `LiveFeed` (live WebSocket with bearer token, 5 s polling fallback, backoff, statuses live/polling/offline/not live/no access/signed out; a 4401 close is re-checked with one poll so a removed invitation isn't mistaken for a sign-out); `EventSchema` readings (schema order, envelope and position fields hidden).
- App: events list (live/upcoming/ended, time zone shown when it differs), event map (MapKit, device dots, geofences, status banner, device card, devices and alerts sheets), not-live and no-access states; stops the feed in the background.
- Tests: ConspectusKit 23/23; app unit 1/1; iOS UI end-to-end 3/3 against the local stack (new: owner creates a live event with devices, readings and an alert rule, invites a guest; the app shows it live with 2/2 reporting, device readings, the current alert, and "No longer available" after the invitation is removed). Screenshots reviewed. No server changes.

### 2026-12-04: I2b demo and settings (branch ios-i2b-demo-settings)
- Owner request after the device test: something to do without an invitation, and a settings page. Scope check agreed: I2b now, push notifications as I3b after I3.
- Demos: `DemoService`/`DemoFeed` in ConspectusKit read the public `/api/demo` endpoints (no sign-in; polling, readings every 10 s); the watch screen takes an event or a demo, with trails for the last 15 minutes, an intro card and an "about this demo" sheet. Reached from "Try a demo" on the welcome screen and a section in the event list (which replaces the empty state).
- Settings (gear, signed in or out): appearance system/light/dark, map standard/satellite, account (sign out; delete account moved to its own page), privacy/terms/contact links, version; debug server picker.
- Tests: ConspectusKit 28/28; app unit 1/1; UI E2E against the local stack 6/6 (new: demo signed out, settings signed out). A value-based NavigationLink inside a pushed view bounced back; demos use destination links.

### 2026-12-04: owner feedback on I2b (branch demo-venice-and-theme)
- Settings sheet stayed dark after switching to Light: preferredColorScheme doesn't reach an open sheet. The theme is now set on the app's windows (overrideUserInterfaceStyle), which also makes "System" return to the phone's setting.
- Drone demo moved over Venice (centre 45.4399, 12.3263; no-fly zone over St Mark's) so the map shows the city, not open water. A running demo now updates its geofences and map centre to the scenario on the first tick after a deploy instead of waiting for the daily rollover (this was also why production briefly showed an old zone far away). The app keeps demo maps on the scenario view instead of fitting to the devices.
- Tests: demo and templates integration tests pass; typecheck passes; demo and settings UI tests pass (screenshots: Venice with the zone on St Mark's; settings sheet in light).

### 2026-12-04: I3 share my location (branch ios-i3-location, ADR 0041)
- Server: migration 0013 (`events.guest_location_sharing`, `location_shares`); `routes/location.ts` (status, opt in/rename, opt out, position upload, owner list and switch); position-only ingestion option and protocol `phone`; shares stop on team removal and account deletion.
- Website: Team tab "Phone location" switch and current shares; privacy notice row for phone location and the 30-day app session.
- App: `LocationSharer` (While Using permission, live updates with a background activity session, throttle per interval, stationary re-send, on-disk queue, auto-stop at the end and on 409/404); opt-in sheet, sharing bar with Stop on the map and the home screen.
- Tests: integration location 5/5 (+ account, collaborators pass); typecheck; ConspectusKit 33/33; UI E2E share test (opt in with permission prompt, position at St Mark's on the owner's map, stop, re-share, owner switch off stops the app). Docker Desktop crashed twice on a full VM disk; removed 135 dangling Conspectus images (labelled) to free 7.5 GB.

