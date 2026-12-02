# Testing

All tests run in Docker. Vitest runs inside the `test` service, which talks to the real stack over the Compose network.

```bash
docker compose run --rm test                          # everything (starts the stack it depends on)
docker compose run --rm --no-deps test npm run test:unit   # unit only
docker compose run --rm --no-deps test npm run typecheck   # tsc
docker compose --profile e2e run --rm e2e             # browser tests (Playwright, ~2.8 GB image, on demand)
docker compose --profile monitoring up -d prometheus grafana   # then the monitoring smoke test:
docker compose run --rm -e PROMETHEUS_URL=http://prometheus:9090 -e GRAFANA_URL=http://grafana:3000 test npx vitest run tests/monitoring
```

| Layer | Location | Notes |
|---|---|---|
| Unit | `tests/unit` | Pure logic: slug rules, schema validation, crypto, admission math |
| Integration | `tests/integration` | Real API, Postgres, Redis, Mailpit; login codes are read from the Mailpit API |
| Monitoring | `tests/monitoring` | Only when `PROMETHEUS_URL` and `GRAFANA_URL` are set (skipped in the default run): targets up, rules loaded, Grafana datasource and dashboard, every panel query is valid PromQL, no anonymous access |
| Lifecycle | `tests/integration/*lifecycle*` | Real orchestrator: provision, ingest, destroy; verifies Docker resources through the socket |

The `test` container mounts the Docker socket **only** to verify that event containers, networks and volumes exist and are later removed.

CI (`.github/workflows/ci.yml`) runs gitleaks, typecheck, the full suite, the browser tests and the monitoring smoke test on every PR.

## Measurements

Local numbers from the dev Mac (Apple Silicon, Docker Desktop limited to 4 GB). **These aren't production numbers.**

### Control plane idle (M0, 2026-12-01)

| Container | Memory |
|---|---|
| api | 38 MiB |
| orchestrator | 38 MiB |
| postgres (control) | 24 MiB |
| redis | 10 MiB |
| mailpit | 15 MiB |
| **Total** | **~125 MiB** |

Images: `conspectus/app:dev` 331 MB; `conspectus/postgis:dev` 702 MB.

### Per-event overhead, provisioning and teardown time (M1, 2026-12-01)

Source: `tests/integration/lifecycle.test.ts` prints a `MEASUREMENTS` line on every run, and `scripts/demo-lifecycle.ts`. Values from 4 local runs:

| Metric | Measured | Notes |
|---|---|---|
| Provisioning (orchestrator, `provision_ms`) | 3.8–6.8 s | Network + volume + PostGIS initdb + healthy + worker migrations + healthy + API attach |
| Provisioning (wall clock from API request) | 4.1–7.2 s | Includes the orchestrator wake-up |
| Teardown (orchestrator, `teardown_ms`) | 0.3–2.9 s | Remove worker, DB container, volume, network; verify each with 404; purge Redis |
| Teardown (wall clock from API request) | 0.5–3.8 s | |
| Event DB container memory | ~112 MiB (limit 192 MiB) | `shared_buffers=32MB`, `max_connections=20`, PostGIS loaded; after ingest |
| Event worker memory | 28–34 MiB (limit 128 MiB) | |
| **Per-event total** | **~145 MiB** | |
| Control plane under test load | ~270 MiB | api 48, orchestrator 42, postgres 83, valkey 33, mailpit 33 MiB |

Capacity check for the 4 GB production target: 2 events × ~145 MiB plus ~270 MiB control plane is about 560 MiB measured. The worst case at the configured limits is 2 × 320 MiB plus about 830 MiB, roughly 1.5 GiB. Dedicated per-event containers fit, so the shared-PostGIS fallback isn't needed (ADR 0007).

### S1: MQTT (2026-12-01)

API memory with the embedded MQTT broker after the full suite: about 58 MiB (it was 48 MiB before MQTT). No new container.

### S2: WebSocket (2026-12-01)

API memory after the full suite with WebSocket ingestion added: about 61 MiB (58 MiB after S1). No new container or port.

### S3: Live push (2026-12-01)

Ingestion to pushed snapshot: under 1.5 s end to end in tests, including the 200 ms debounce (was up to 2 s polling plus request time). A burst of 30 requests produced far fewer than 30 snapshots. API memory after the full suite: about 57 MiB, within the normal range.

### S4: Traefik (2026-12-01)

Traefik memory after the full suite: about 22 MiB (limit 96 MiB). API about 58 MiB. Idle WSS and MQTTS connections through Traefik stay up for more than 65 s (the Traefik v3 default read timeout would cut them at 60 s).

### S8: Event archive (2026-12-01)

`scripts/measure-archive.ts`: 50,000 messages, archive in 20 s, 3.4 MiB, worker 44 → 86 MiB peak; 120,000 messages, 24 s, 8.0 MiB, 45 → 94 MiB peak (limit 128 MiB). Memory is roughly flat in dataset size (streamed).

### S18: Monitoring (2026-12-02)

Idle, after the metrics and monitoring tests: Prometheus about 67 MiB (limit 192 MiB, 13 PIDs). Grafana 13 about 230–245 MiB (limit 320 MiB, about 144 PIDs) with `GOMEMLIMIT=200MiB`; without the soft limit it grew to its 256 MiB cgroup limit and hit the 128 PID limit, which broke its healthcheck. API and orchestrator RSS stayed about 55 and 49 MiB with metrics on. The Grafana image takes about 1.3 GB on disk.

### M1 test inventory

`docker compose run --rm test`: **171 tests in 32 files, all passing** (about 2 min locally). The TLS tests (MQTTS, HTTPS, WSS through Traefik) need `sh scripts/dev-certs.sh` first; CI runs it, and those tests are skipped (and reported) without the CA. The routing suite includes one deliberate 65 s idle wait.

| File | Covers |
|---|---|
| `unit/config.test.ts` | Slug rules, reserved slugs |
| `unit/telemetry.test.ts` | Schema definitions, semantic mapping, message validation, lifecycle windows, AES-GCM, CSV |
| `unit/specs.test.ts` | Orchestration boundary: allowlisted images, no privileged/host mounts/host network, cap drop, internal networks, name validation |
| `integration/health.test.ts` | Stack health, Mailpit |
| `integration/auth.test.ts` | Email-code flow via Mailpit, single use, lockout, rate limit, logout |
| `integration/events.test.ts` | Validation, admission control (max 2 overlapping), slug reuse, destroying an unprovisioned event |
| `integration/lifecycle.test.ts` | Real provisioning, schema versions, devices (manual/CSV/revoke), ingestion semantics, out-of-order, geofence and threshold alerts, simulator, JSONL/CSV export, memory, manual destroy with verified removal, no re-provisioning, automatic expiry destroy |
| `integration/isolation.test.ts` | Cross-user API access, cross-event tokens, separate containers/volumes/credentials, no network path from event A to event B or the control plane, independent teardown |
| `integration/web.test.ts` | SPA bundle (landing page, MapLibre + OpenFreeMap), SPA route fallback |
| `integration/mqtt.test.ts` | MQTT: auth refusals, topic ACL (foreign/wildcard subscribe denied, foreign/retained publish disconnects), PUBACK only after commit, ack-topic results, duplicates, invalid JSON, QoS 0, shared pipeline/exports, cross-event isolation, revoke/rotate disconnect, TLS, simulator over MQTT, destroy disconnects |
| `integration/websocket.test.ts` | WebSocket: refusals before upgrade (bad token, unknown event, other event's token), first-frame auth (wrong token, early telemetry, 5 s timeout), ack only after commit, per-message results, duplicates, in-order acks for pipelined frames, ping, unknown type, bad JSON stored as rejected, oversized batch, 1 MiB frame limit (1009), shared pipeline/exports, cross-event isolation, revoke/rotate close (4401), simulator over WebSocket, destroy closes |
| `integration/live.test.ts` | Live push: 401/403 (foreign Origin)/404 (other user, unknown)/409 (not live) before upgrade, initial snapshot matches GET /state, push on ingestion (<1.5 s), worker position, threshold alert, device registration, burst coalescing and fan-out to two dashboards, logout closes 4401, destroy closes 4409 |
| `unit/hosts.test.ts` | Host classification (app, event, reserved, nested, look-alike), event-host path rewriting, event URLs, proxy trust |
| `integration/routing.test.ts` | Through Traefik: app host and security headers, event URLs, event-host ingestion and redirect, control-plane routes 404 on event hosts, reserved/nested subdomains, owner-only slug lookup, host-only cookie, HTTPS wildcard cert and TLS 1.1 refused, WSS and MQTTS idle > 60 s |
| `unit/playback.test.ts` | Gap threshold, binary search, measured/interpolated/last-known/stale rules, trails |
| `integration/history.test.ts` | Playback API: summary and intervals, test-data toggle, track order with late arrivals, sampling, time windows, state at t (payload, next, no-position messages), alerts by time, annotations CRUD and validation, owner-only, input validation, migration backfill |
| `unit/charts.test.ts` | SVG chart builders: ticks, number formatting, escaping, tooltips, empty states |
| `integration/analytics.test.ts` | Analytics with hand-derived expectations: intervals, gaps, availability formula, loss (regular vs irregular), distance, derived speed, battery rate, field stats/histogram/trend, z-score and IQR outliers, geofence time with gap cap, alert breakdowns, spatial grid, preflight exclusion, single active run, JSON download, owner-only, validation |
| `integration/reports.test.ts` | PDF reports: worker generation, single active job, inline/attachment headers, page-count range, decoded text for every section, data and honest labels (provisional, silent devices, time zone, no tokens), owner-only, file-name validation |
| `integration/archive.test.ts` | Event archive: worker build, single job, download size and SHA-256, unzip, layout, manifest checksums and completeness, original payload key order, CSV quoting, Parquet read-back, Excel rows, GeoJSON, alerts, annotations, analytics, report, diagnostics, credential scan, 24 h expiry (410), delete, owner-only, GeoJSON export |
| `unit/lorawan.test.ts` | DevEUI normalization, Cayenne LPP reference vectors and round trip, TTN and ChirpStack mapping, retries, ignored events, invalid bodies |
| `integration/lorawan.test.ts` | LoRaWAN webhooks: DevEUI registration, TTN and ChirpStack end to end, duplicates on retry, Cayenne LPP decoder, unknown DevEUI (202), schema rejection, 400s, token auth matrix, owner-only, event-host route, simulator as both servers |
| `integration/collaborators.test.ts` | Roles: invitation email, shared listing with role, observer allow and deny matrix, administrator rights and limits, invite validation, role change and re-invite, revocation (404, live socket 4401), audit trail, strangers 404 |
| `unit/ipallow.test.ts` | CIDR parsing and matching (IPv4, IPv6, mapped) |
| `integration/public.test.ts` | Public events and IP allowlists: private default, exact disclosure and redaction, anonymous access limits, owner-only validated settings, lockout guard, dashboard denial, spoofed forwarded headers ignored, ingestion allowlist on REST, WebSocket, MQTT direct and over TLS proxy, LoRaWAN |
| `integration/admin.test.ts` | Platform admin: invisible to non-operators, payload-free overview, read-only resource stats (token-protected, Conspectus-only), settings and enforcement (creation pause, quota, capacity, maintenance scope, paused registrations), suspend and unsuspend, retry provisioning and destruction, operator removal with owner email, audit, typed settings storage |
| `integration/status-feedback.test.ts` | Status page (real samples, no internals, notices, maintenance) and feedback (kinds, auth, strict diagnostics, path stripping, operator email, triage, audit) |
| `unit/demo.test.ts` | Demo scenarios valid, bounded, continuous, deterministic |
| `integration/demo.test.ts` | Demo off by default; real event provisioned and fed through ingestion; anonymous state, meta and tracks; no tokens; read-only; researcher capacity unaffected; system account suspended; disabling destroys |
| `integration/groups.test.ts` | Device groups: CSV grouping, CRUD and validation, group- and device-targeted rules, analytics aggregates, observer read-only, delete cascade |
| `integration/templates.test.ts` | Templates: built-ins, applied after provisioning, save and recreate (groups, group rules; device rules excluded), privacy, unknown IDs, deletion |
| `integration/pwa.test.ts` | Manifest and icons (real PNG sizes), service worker headers and scope, no API caching, shell links |
| `e2e/ui.spec.ts` (Playwright, profile `e2e`) | 11 browser tests (incl. observer view, anonymous public page, platform admin, status page and feedback, live demo, device groups, templates, installable app): landing page, sign-in UI with a Mailpit code, live map canvas, live update pushed over the live socket with no polling requests, playback tab (banner, scrubber ends, values, annotation), analytics run and results, report generation and PDF fetch, archive build and download, LoRaWAN integration creation, device detail panel with warning highlight |

### Not covered by automated tests (honest gaps)

- Browser tests run in headless Chromium with SwiftShader WebGL. Map tiles load from OpenFreeMap over the internet, and the tests don't depend on tile content.
- The Grafana dashboard's rendering was reviewed manually from a Playwright screenshot (`docs/monitoring/grafana-overview.png`). The automated test checks provisioning and that every panel query is valid, not how panels look.
- No alert is driven into a firing state by a test. Rules are checked for load health and valid expressions only.
- Code expiry (10 min) isn't exercised in real time; it's enforced by the `expires_at > now()` query.
- Recovery after an orchestrator crash mid-provision depends on lease expiry (3 min). The code path exists, but no automated test kills the orchestrator mid-run.

## Visual review and accessibility (S26)

```bash
docker compose --profile e2e run --rm -e VISUAL=1 -v "$PWD/artifacts/visual:/app/test-results" e2e npx playwright test -c tests/e2e/playwright.config.ts visual
```

Seeds a realistic event, captures landing, dashboard and six event tabs at 1440×900, 834×1112 and 390×844 in light and dark themes (36 images plus status and demo), and runs axe (WCAG 2 A/AA) on five pages; serious or critical violations fail the test. Last result (2026-12-02): screenshots reviewed, no serious or critical violations. Selected screenshots are in `docs/screenshots/`.
