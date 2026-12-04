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

M1 deliberate simplifications (see ADRs): path-based event URLs instead of subdomains (Traefik routing is stretch), live map refreshed by polling instead of WebSockets (replaced by push in S3), owner-only roles.

## S1: MQTT ingestion (owner-selected, 2026-12-01)

1. Broker endpoint: `mqtt://` :1883 and `mqtts://` :8883 (TLS when a certificate is configured)
2. Device auth: username = event slug, password = device token; unknown, revoked or non-live gets refused
3. Topic ACL: publish own telemetry topic only, subscribe own ack topic only; no retain or wildcards
4. Same pipeline as REST: validation, idempotency, duplicates, batches, out-of-order, event window
5. QoS 1/2 acknowledgement only after commit; per-message results on the ack topic; semantics documented
6. Revocation, rotation and event destruction disconnect live sessions
7. Simulator `--protocol mqtt`
8. Automated tests for all of the above, including isolation and TLS

## S2: WebSocket ingestion (owner-selected, 2026-12-01)

1. Endpoint `GET /api/v1/ingest/<slug>/ws` on the API port (`wss://` once TLS terminates in front)
2. Device auth without the token in the URL: `Authorization: Bearer` on the upgrade, or a first `auth` frame within 5 s for browsers
3. JSON frame protocol: `telemetry` with a client `ref`, `ack` with per-message results, `ping`/`pong`, `error`; close codes documented
4. Same pipeline as REST and MQTT: validation, idempotency, duplicates, batches, event window
5. `ack` only after commit; frames processed and acknowledged in order; bounded pending frames and frame size
6. Revocation, rotation and event destruction close live connections; heartbeat drops half-open ones
7. Simulator `--protocol ws`; connection details in the event's Data tab
8. Automated tests for all of the above, including isolation

## S3: Live dashboard push (owner-selected, 2026-12-01)

1. Owner-only `GET /api/events/<id>/live` WebSocket: session cookie, Origin check, 401/403/404/409 before the upgrade
2. Event DB announces changes (NOTIFY from statement-level triggers); no new network paths
3. One coalesced snapshot stream per event, fanned out to every open dashboard; same shapes as the REST endpoints
4. Logout or session expiry closes the socket (4401); event leaving the live states closes it (4409)
5. Map tab uses push, falls back to 2 s polling while disconnected, reconnects with backoff, shows live status
6. Automated tests: auth and isolation, push on ingestion, processing, alerts and device changes, coalescing, closes; browser test with no polling while live

## S4: Traefik routing and TLS (owner-selected, 2026-12-01)

1. Traefik in front of the API (file provider, no Docker socket): HTTP :8080, HTTPS :8443, MQTTS :8883 in dev
2. Event subdomains `<slug>.<base>`: device ingestion (`/api/v1/telemetry`, `/api/v1/ws`), `/` redirects to the dashboard; everything else 404
3. No per-event routes, DNS records or certificates: one wildcard certificate and wildcard routing
4. TLS for HTTPS, WSS and MQTTS with a local dev CA; TLS 1.2 minimum; security headers
5. Host-only session cookie; only the proxy may set `X-Forwarded-For`
6. Long-lived WebSocket and MQTT connections survive the proxy (no 60 s cut)
7. Production example config for Let's Encrypt DNS-01 (Azure DNS since 2026-12-01; originally DigitalOcean) and HSTS, documented in DEPLOYMENT.md
8. Automated tests through the proxy, including TLS and isolation of control-plane routes

## S5: Historical playback (owner-selected, 2026-12-01)

1. Per-message measured positions (worker plus backfill), no manual locations mixed in
2. Timeline scrubber, play/pause, speed, date range, device filter, preflight-data toggle
3. Positions and trails at t, labelled measured / interpolated / last known / stale; no extrapolation
4. Values at t for all visible devices (comparison), exact from original payloads
5. Geofence and threshold alerts and research annotations on the timeline; annotations create/list/delete
6. Visually distinct from live (separate tab, banner, amber styling)
7. Bounded queries (read-only, timeout, sampling with disclosure, point cap)
8. Automated tests (API, position rules, browser flow)

## S6: Research analytics (owner-selected, 2026-12-01)

1. On-request runs computed by the event's own worker (bounded container), after telemetry backlog, one at a time
2. Reporting: intervals, gaps, availability, delays, late arrivals; loss estimated only for regular reporters
3. Numeric fields: statistics per device and overall, distributions, trends; configurable outlier detection (z-score/IQR)
4. Battery, distance and speed (derived vs measured labelled), geofence time and violations, alert frequency, spatial coverage and heatmap
5. Methods and limitations in every result; no fabricated metrics; no AI
6. Analytics tab with charts, JSON download
7. Automated tests with hand-derived expectations

## S7: PDF research reports (owner-selected, 2026-12-01)

1. Generated on request by the event's own worker; stored in the event DB; deleted with the event
2. Overview, duration, device summaries and availability, battery
3. Movement map with geofences (measured positions; no basemap, stated), distance and speed
4. Telemetry charts and statistics, outliers; geofence activity; alert history; annotations
5. Data quality observations, limitations and methodology; Final/PROVISIONAL label
6. Preview and download (owner-only)
7. Automated tests that decode the PDF text

## S8: Complete event archive (owner-selected, 2026-12-01)

1. One zip with the §17 layout: README, manifest, report, config, schema and history, devices, groups, telemetry (JSONL, CSV, Excel, Parquet, GeoJSON), geofences, alerts, annotations, analytics, charts, rejected-payload diagnostics
2. Original payload representation preserved; credentials excluded
3. Manifest with per-file SHA-256, sizes, rows, completeness cross-checks and notes
4. Streamed generation (bounded memory) by the event worker beside ingestion; event-owned chunk storage
5. Owner-only download, 24 h expiry, retention of 2, size quota, deletion with the event
6. Individual GeoJSON export
7. Automated tests that unzip and verify; measurement on 50k and 120k messages

## S9: LoRaWAN adapters (owner-selected, 2026-12-01)

1. Authenticated forwarding adapters for The Things Stack v3 and ChirpStack v4 HTTP integrations (no network server)
2. Per-event integration tokens (hashed, kind-bound, revocable, rotatable); event-host webhook URLs
3. DevEUI on devices (form, CSV); uplinks matched by DevEUI; unknown or revoked answered without retry storms
4. Decoding by the network server's formatter or the built-in Cayenne LPP decoder; no user decoder code
5. Shared pipeline: validation, commit before 200, idempotent retries, radio metadata as fields
6. Status counters for connectivity checks; integration guide; simulator acting as both servers
7. Automated tests

## S10: Collaborator roles (owner-selected, 2026-12-01)

1. Event roles: owner, event administrator, event observer (platform admin and public observer stay with their own milestones)
2. Owner invites by email (invitation email), changes roles, revokes at any time; audit log
3. Server-side enforcement on every route through one access check; 404 for non-members, 403 for insufficient role
4. Observers: read-only, no raw exports or archives, no credentials; live socket closes on revocation
5. Shared events in the collaborator's dashboard; role-aware UI and Team tab
6. Automated tests for the full role matrix

## S11–S14: Public and admin (owner-selected, 2026-12-01; scope check agreed: four PRs)

- **S11 Public events and IP allowlists:** private by default; owner-chosen public read-only page with explicit disclosure; separate dashboard and ingestion CIDR allowlists enforced on every surface (HTTP, WebSocket, MQTT with PROXY protocol, LoRaWAN); trusted-proxy client IPs; tests.
- **S12 Platform administrator and admin dashboard:** config-defined operators; metadata-only overview (states, capacity, devices, ingestion rate, backlog, storage, health, deletions); read-only resource stats from the orchestrator; settings (pause registrations or creation, maintenance, capacity, quota); suspend accounts; retry provisioning or destruction; operator removal; audit log; tests.
- **S13 Status page and feedback:** public `/status` from per-minute self-measurement (no internal details) with operator notices; consented, field-limited in-app feedback (bug, feature, usability) with operator triage, email for bugs, audit; tests.
- **S14 Public demo:** Launch live demo; four synthetic scenarios as shared isolated stacks on the genuine ingestion pipeline (one per scenario, not per visitor), outside researcher capacity, operator-enabled (default off); read-only, rate-limited viewer with map, trails, replay, alerts, statistics and analytics; tests.

## S15–S17: Researcher features (owner-selected, 2026-12-01)

- **S15 Device groups:** overlapping coloured groups; CSV `group` column; map and playback filters; rules targeting a group or device; group analytics, report table, archive; tests.
- **S16 Event templates:** built-in starters plus saved event setups (schema, groups, geofences, rules, map view), applied after provisioning; private to the owner; tests.
- **S17 Installable app (PWA):** manifest and icons, shell-only service worker (never caches the API), offline page, Install button; tests.

## S18: Prometheus and Grafana (owner-selected, 2026-12-02)

- Internal `/metrics` on the API (:9464), the orchestrator and Traefik; counts, durations and states only. `monitoring` profile with Prometheus (retention, alert rules) and Grafana (provisioned datasource and overview dashboard); smoke test in CI; tests. ADR 0025.

## S19: Requirements gap analysis (2026-12-02)

`docs/GAP-ANALYSIS.md` (concise) and `docs/REQUIREMENTS-AUDIT.md` (row-by-row evidence). Owner approved S20–S31 (SPEC §0.12). The former stretch items (k6, Terraform, Ansible, production preparation) are now S27 and S29; a real production deployment still needs owner authorization.

## Remaining milestones (owner-approved, 2026-12-02)

Item numbers refer to `docs/GAP-ANALYSIS.md`. Each milestone is done when its rows in `docs/REQUIREMENTS-AUDIT.md` are ✅ or documented ⛔.

- **S20 Beta limits and lifecycle gaps** (1.1, 1.2, 2.11, 2.12, 2.15, basic rate limits). Acceptance: 3-day live limit, 100 active devices, one overlapping event per account and per-device/per-event message limits all enforced by the API with tests; preflight clearing removes only test data (test); signed receipts verify offline with the published key; kill-mid-provisioning and kill-mid-destruction tests pass; limits and a countdown shown in the UI.
- **S21 Alert engine** (1.3, 1.4, 2.2, 2.3, 2.4). Acceptance: offline, dwell, proximity and custom-condition rules; severity, cooldown, persistence; acknowledge and resolve; enable/disable; late data never raises a current alert; expected reporting interval drives status; worker tests with hand-derived expectations; rule UI for every type.
- **S22 Device onboarding and SDKs** (1.5–1.10). Acceptance: enrollment tokens (expiry, device limit, revocation, abuse tests); connectivity view; per-event connection page; OpenAPI plus contract test; Python and JavaScript SDKs tested against the stack in Docker; cURL, MQTT, ESP32, Arduino and Raspberry Pi examples labelled by validation level; QR provisioning without long-lived tokens.
- **S23 Simulator and setup screens** (1.11, 2.1, 2.5–2.9, 2.14). Acceptance: researcher starts, pauses, resumes and stops simulations in the UI through the real pipeline under quotas, simulated devices labelled; live inspector; guided creation wizard; schema form editor; device panel charts; Overview tab; two new built-in templates.
- **S24 Map tools** (1.12). Acceptance: layer switcher with unavailable states and attribution; clustering; per-device icons; measure distance and area; circle and rectangle drawing; waypoints and markers; GeoJSON and KML import with invalid-input tests; fit-to-devices; tile-failure fallback; provider configuration documented.
- **S25 Capacity and scheduling** (1.13, 1.14, 2.13). Acceptance: availability calendar; alternatives on refusal; waiting list; confirmation and cancellation; reserved, opportunistic and emergency rates distinguished and tested; per-event storage quota; operator reservations view.
- **S26 Design and usability** (2.16–2.18). Acceptance: the deliverables in SPEC §0.12 and the owner's S26 list; axe with no serious violations; screenshots at desktop, tablet and mobile in both themes reviewed and corrected (one pass plus up to two corrective passes).
- **S27 Benchmarks** (1.15, 3.7, 3.8). Acceptance: containerized k6 profile; every listed workload recorded with environment and method, labelled local; provisioning-time cause identified; capacity defaults justified.
- **S28 Security hardening** (3.5, 3.6). Acceptance: dependency audit, image scan and SBOM runnable in Docker; threat model; adversarial test suite; socket-proxy decision; template location consent enforced server-side.
- **S29 Deployment preparation** (Azure, then DigitalOcean in S29b, SPEC §0.14) (1.16, 3.1–3.4). Acceptance: production compose validated; Terraform validate/plan instructions (never applied); Ansible syntax-checked; runbooks, backups, upgrade/rollback, launch checklist; external requirements listed.
- **S30 Portfolio and packages** (2.19, 2.20). Acceptance: portfolio README with diagrams and measured numbers; engineering case study; self-contained sdk, simulator and examples folders; publication steps documented, not executed.
- **S31 Final integrated validation** (3.10). Acceptance: accelerated full-lifecycle acceptance run across protocols; full suite; visual checks; consolidated handoff.

## S32: Public website pages (owner-requested, 2026-12-03)

About, use cases, docs, engineering, technology, benchmarks, security, privacy, terms (free beta), Hire Baseem and contact pages in the existing design; four-section footer; per-route metadata, sitemap and robots (ADR 0039). Privacy and terms approved by the owner (not lawyer-reviewed).

## I0–I5: iOS guest app (owner-requested, 2026-12-03; ADR 0040, SPEC §0.15)

A native iPhone app for a guest invited to an event: watch it, and optionally share the phone's location as a device. Nothing else.

- **I0 Foundation.** ADR, spec amendment, `apps/ios` (SwiftUI app + `ConspectusKit` package), app icon, light and dark theme, macOS CI. Acceptance: the app builds and its tests pass on CI and in the simulator.
- **I1 Sign-in and account.** App session tokens; account deletion (app and website); email-code sign-in in the app. Acceptance: sign in, stay signed in, sign out and delete the account against the local stack and production.
- **I2 Watch an event.** Invited events; live map with device pop-ups and latest values; alerts; stale and offline states; ended or removed invitations. Acceptance: tested by the owner on their iPhone.
- **I2b Demo and settings** (owner-requested, 2026-12-04). Try the public demos without an account (welcome screen) and from the event list; settings for appearance (system, light, dark), map style, account (sign out, delete) and links. Acceptance: demo and settings UI tests pass; tested by the owner on their iPhone.
- **I3 Share my location.** Member opt-in endpoint and owner switch; opt-in screen; location at the event's interval (10 s minimum), locked-screen operation, offline queue, visible indicator, one-tap opt-out, automatic stop at event end. Acceptance: a guest appears on the map and disappears from sharing on opt-out.
- **Free, no pricing** (owner request, 2026-12-04, before I4; SPEC §0.16, ADR 0042). No pricing, plans, paid tiers or money anywhere; `/pricing` becomes `/free` with the promise and the fair limits. Acceptance: no price or paid-plan mention on the website, app or API; `/pricing` redirects; limits unchanged.
- ~~**I3b Push notifications**~~ (dropped by the owner on 2026-12-04 after the I3 device test: not needed). Device registration, delivery through Apple's push service (key in production secrets only), "event is live" and alert notifications with per-event choices (all, critical only, off). Acceptance: a notification reaches the owner's iPhone for a live event and an alert.
- **I4 Review readiness.** Reviewer access and review event; privacy manifest and labels; privacy notice and threat model updates; VoiceOver and Dynamic Type. Acceptance: checklist complete. Checklist and owner steps: [docs/APP-STORE-REVIEW.md](docs/APP-STORE-REVIEW.md).
- **I5 Release.** TestFlight build, then App Store submission with reviewer notes. Only with the owner's go-ahead.
