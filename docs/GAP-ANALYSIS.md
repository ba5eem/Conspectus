# Gap analysis: original specification vs. current implementation

**Date:** 2026-12-02 · **Baseline:** `main` at `b78830d` (M0, M1, S1–S18) · **Status:** for owner review; nothing here is authorized yet.

**How this was done.** The original spec (`docs/SPEC.md` §1–§30, as amended by §0) was compared against the source, the tests, ROADMAP, PROGRESS and the ADRs. Nothing was re-run: existing test evidence was used. Row-by-row evidence (file paths, tests) is in [REQUIREMENTS-AUDIT.md](REQUIREMENTS-AUDIT.md).

**Ground rules for the remaining work.** Finish the product without rebuilding it. Keep the existing stack (Vite/React, Fastify, Aedes, Valkey, custom SVG charts, our PostGIS images), the per-event container architecture, the existing interfaces and all validated behaviour. Every item below **adds to** what exists.

**Labels.** **Essential**: an explicit original requirement that §0 hasn't superseded. **Optional**: polish, or an enhancement beyond the literal requirement.

---

## 1. Missing product features

| # | Feature (spec) | What exists today | What remains | Priority |
|---|---|---|---|---|
| 1.1 | **Free-beta limits enforced on the server** (§4) | Preflight ≤ 7 d and post-event ≤ 48 h are enforced. An operator setting `eventsPerOwner` exists. | Cap live operation at **3 days** (the code currently allows 31). Cap **devices at 100 per event** across manual, CSV and LoRaWAN registration (nothing caps it now). Default to **one non-destroyed event per account** (the current default is unlimited). Show the limits in the UI. | Essential |
| 1.2 | **Clearing preflight test data** (§8) | Messages before `starts_at` are flagged `is_test`, and playback, analytics and reports can hide them. | An owner action that deletes only `is_test` rows (plus derived positions and alerts), allowed only before research data exists, with a test proving active data is untouched. | Essential |
| 1.3 | **Advanced alert rules** (§14) | Numeric threshold rules and polygon enter/exit, targeted at a device, a group or all devices. | Rule types: **offline / not reported for N**, **dwell in zone**, **proximity to another device** (PostGIS, without comparing every device pair), **custom conditions** (equals/contains on string, boolean and enum fields). Per-rule **severity**, **cooldown** and **persistence duration**. | Essential |
| 1.4 | **Alert acknowledgement and resolution** (§14) | Alerts are an append-only list. Rule firing state is tracked internally. | Acknowledge (who, when), mark resolved when the condition clears, and an alerts view that separates current, acknowledged, resolved and historical. | Essential |
| 1.5 | **Enrollment tokens** (§10) | Manual and CSV registration with per-device tokens, rotation and revocation. | Restricted event enrollment tokens (expiry, device limit, revocable) that let a device register itself and receive its own credential. Rate limiting and abuse tests. | Essential |
| 1.6 | **Device connectivity test** (§10) | LoRaWAN status counters only. | A per-device "test connection" (last authenticated attempt, last accepted and last rejected message, with reasons) so researchers can debug devices on their own. Recent authentication failures shown to the owner. | Essential |
| 1.7 | **Event-specific connection docs and OpenAPI** (§10, §5, §26) | The Data tab shows URLs and topics per protocol. | A generated per-event "Connect devices" page with copy-ready snippets filled with the event's URLs. An OpenAPI document for the device API, plus a contract test. | Essential |
| 1.8 | **Device SDKs** (§10, §12, §25) | The self-contained simulator already has buffering, retry and backoff logic. | **Python** and **JavaScript** SDKs (REST, MQTT, WebSocket; batching, persistent offline buffer, backoff, timestamp preservation, dedup IDs, handling of acks), each tested against the real stack in Docker. | Essential |
| 1.9 | **Integration examples** (§10) | LoRaWAN guide only. | cURL, Python, JavaScript, MQTT client, **ESP32**, **Arduino** and **Raspberry Pi** examples. The firmware examples are labelled *not hardware-validated*. | Essential |
| 1.10 | **QR provisioning** (§10) | None. | A QR code holding connection settings plus a short-lived enrollment code, never a long-lived device token. | Essential ("where practical") |
| 1.11 | **Researcher-run simulator in the dashboard** (§19) | A CLI simulator (terminal + Docker) and four public demo scenarios on the real pipeline. | A Simulate panel: device count up to the event limit, frequency, scenario (stationary, random, waypoints, formation, vehicle), battery drain, noise, dropouts, delays, duplicates, invalid payloads, geofence violations, seed. Start, pause, resume and stop, running server-side through `ingest-core` under the event's quotas. Simulated devices flagged and labelled. Reuse the demo engine; don't replace it. | Essential |
| 1.12 | **Map tools** (§13) | MapLibre with OpenFreeMap streets, live markers, group colours and filters, trails, heatmap, polygon drawing. | Layer switcher. **Satellite and terrain/3D** via configurable providers, shown as *unavailable* until a key is set, with attribution. Clustering. Per-device icon and colour. Altitude display. Distance and area measurement. Circle and rectangle drawing. Waypoints and custom markers. **GeoJSON and KML import** (validated, size-capped) as overlays or geofences. Fit-to-devices on the live map. Fallback when tiles fail. | Essential (satellite/terrain imagery itself ⛔ until you provide a key) |
| 1.13 | **Capacity calendar and reservations** (§20) | Scheduling an event reserves its whole lifecycle window. Admission control (max 2 overlapping) is serialized under a lock. | An availability calendar, **alternative dates suggested** when a request returns 409, explicit reservation confirmation (in-app plus email) and cancellation, a **waiting list** (offered when capacity frees up), and limits on reservation abuse (how far ahead, how many cancellations). | Essential |
| 1.14 | **Per-event ingestion and storage quotas; adaptive allowances** (§20, §9) | Body and batch size limits. A 512 MiB archive quota. A 1000-row cap on rejected payloads. | A reserved message-rate allowance per event, derived from expected devices × frequency. **Opportunistic extra rate** when the server is idle, never taken from another event's reservation. **Emergency throttling** driven by worker backlog and disk. Throttling shown in the UI as distinct from rejection. A per-event telemetry storage quota. | Essential |
| 1.15 | **k6 benchmark suite** (§26) | Measured provisioning, teardown, per-event memory and archive build times. | A k6 container (behind a profile) with bounded scenarios: 100 devices at 1 s and at 5 s, two concurrent events, dashboard viewers, a large history, concurrent reports and archives, bursts, a reconnect storm, and demo traffic alongside. Results recorded in TESTING.md and labelled *local Mac*. | Essential |
| 1.16 | **Infrastructure as code** (§0.7, §0.11, §27) | A Traefik production example using Azure DNS. | Terraform (Azure: VM, NSG, DNS zone; plan-only, never applied) and an Ansible playbook (Docker, firewall, SSH hardening, unattended upgrades) for an existing Ubuntu VM. | Essential |

## 2. Partially implemented features

| # | Feature (spec) | What exists today | What remains | Priority |
|---|---|---|---|---|
| 2.1 | Event creation wizard (§8) | A single form: name, slug, timezone, dates, preflight days, expected devices, map centre, template. | Turn it into guided steps and add what's missing: description, privacy, collaborators to invite, expected reporting frequency, a schema step, a map picker, and a capacity check before submitting. The existing API stays; the wizard calls the existing endpoints. | Essential |
| 2.2 | Rule enable/disable (§14) | `alert_rules.active` column. | PATCH route and UI toggle. | Essential |
| 2.3 | Delayed telemetry and alerts (§14) | Late messages don't move the device backwards in time. | Messages that arrive well after their measurement time are recorded as historical events, never raised as current alerts. | Essential |
| 2.4 | Online/offline status (§10) | A fixed 5-minute rule. | An expected reporting interval per event or device, used for status and the offline rule. | Essential |
| 2.5 | Live telemetry inspector (§12) | The Data tab lists recent telemetry and rejected payloads with errors. | One live inspector view: accepted and rejected stream, validation errors, connection status per protocol, last seen, measured reporting frequency per device. | Essential |
| 2.6 | Schema editor and schema-driven UI (§11) | Full schema model (types, units, min/max, enum, warnings, visualization, semantics, versioning). The editor is part form, part JSON. | Form controls for every field option. The device panel honours `visualization`, highlights warning thresholds and shows a history chart. Telemetry value filters on the map and device list. Schema templates offered in the editor. | Essential |
| 2.7 | Device detail panel (§13) | Name, ID, groups, status, last seen, location, latest values. | Per-field history graphs (bounded query), the device's trail, recent alerts, configuration summary. | Essential |
| 2.8 | Simulator movement and behaviour (§19) | CLI: circular orbits, offline buffering, duplicates, out-of-order, seeds. Demo: richer scripted scenarios. | Covered by 1.11. The CLI also gets the new scenario options so it stays usable as the standalone `conspectus-simulator`. | Essential |
| 2.9 | Built-in templates (§18) | Drones, environment, robotics, search-and-rescue. | Add **GPS tracking** and **weather station**. Include dashboard preferences in templates. Check that the server, not just the UI, requires consent before a template stores locations. | Essential (the consent check is a security item) |
| 2.10 | Individual Parquet export (§17; Excel removed by the owner, SPEC §0.13) | Both exist inside the archive. | Expose them as individual downloads by reusing the archive writers. | Optional (they're already deliverable via the archive) |
| 2.11 | Deletion receipt (§8) | An accurate JSON receipt in the control DB. | Sign it (for example Ed25519 with a published key) so a researcher can verify it outside the platform. | Essential ("independently verifiable" in your brief; the spec says "accurate") |
| 2.12 | Restart and interruption recovery (§8, §26) | Reconcile on startup. Manual checks in M1. | Automated tests that kill the orchestrator mid-provisioning and mid-destruction, plus a stale-lease / late-message test after destruction. | Essential |
| 2.13 | Capacity signals (§20, §21) | The orchestrator reports container CPU, memory and disk to the admin dashboard. | Feed backlog and disk into admission and throttling (1.14). Add container network bytes. A reservations view for operators. | Essential |
| 2.14 | Navigation structure (§13) | Map, Playback, Analytics, Reports, Schema, Devices, Alerts & rules, Data, Team, Settings. | An **Overview** tab (status, countdown to expiry, counts, active alerts). Separate Groups and Geofences views (both are currently folded into other tabs). | Essential |
| 2.15 | Expiration countdown (§8) | Expiry timestamp in the header. | A live countdown and the remaining export window. | Essential |
| 2.16 | Landing page (§22) | Headline, calls to action, short capability list, Launch live demo. | The sections the spec lists: the problem, audience, how temporary environments work, protocols, schemas, mapping, data ownership and privacy, free-beta limits, use cases, developer docs, future plans marked *coming soon*. Plus meta and Open Graph tags, `robots.txt` and a sitemap; `noindex` on app routes. | Essential |
| 2.17 | Themes, tokens, accessibility, responsiveness (§22, §23) | Light and dark follow the OS. Colour tokens. Native controls. PWA. | An in-app theme toggle and a dark map style. Spacing and type tokens. Consistent loading, empty and error states. An accessible tab bar and keyboard navigation. An axe check and viewport screenshots (desktop, tablet, mobile) in the e2e profile, then fix what they find. | Essential |
| 2.18 | Visual identity (§22) | Clean, functional styling and a concentric-ring logo. | A careful refinement pass toward the instrumentation / cartography direction (typography, density, severity colours), keeping layouts and components. | Essential, but **iterative**: scope it with you |
| 2.19 | README and portfolio (§25) | A short README, 3 screenshots, 25 ADRs. | A portfolio README with architecture, lifecycle and deployment diagrams, measured benchmarks, a security model, a note on AI-assisted development, and links to the packages. | Essential |
| 2.20 | Extractable packages (§0.4, §25) | The simulator is self-contained. | Self-contained `sdk/`, `examples/` and `services/simulator/` folders, each with a README, LICENSE and Docker usage, plus a documented (not executed) process for publishing them. | Essential |

## 3. Production-readiness requirements

| # | Requirement (spec) | What exists today | What remains | Priority |
|---|---|---|---|---|
| 3.1 | Production compose (§2, §27) | Dev compose with health checks and event container limits. | `compose.production.yaml`: pinned image tags, restart policies, resource limits on control-plane services, log rotation, no dev services (Mailpit), loopback-only internals. Validated with `docker compose config` in CI. | Essential |
| 3.2 | Production env template and secrets guide (§27) | `.env.example` for dev. | `.env.production.example` (placeholders only) and a secret-handling guide (master key, DNS-01 identity, SMTP). | Essential |
| 3.3 | Azure deployment docs (§0.11, §27) | DEPLOYMENT.md (42 lines), Azure DNS example. | A step-by-step runbook (VM size, NSG ports, DNS delegation from Squarespace, wildcard, DNS-01 with managed identity), a launch checklist, upgrade, rollback and troubleshooting. | Essential |
| 3.4 | Backups and recovery (§27) | None. | A control-plane-only backup (pg_dump in a container, retention), restore drill instructions, and an explicit statement that research data is never backed up beyond its lifecycle. | Essential |
| 3.5 | CI security scanning (§27) | gitleaks. | `npm audit` (or osv-scanner), container image scanning (Trivy), SBOM generation (Syft/CycloneDX), and a lint step. Containerized and non-blocking at first. | Essential |
| 3.6 | Threat model and security review (§9, §15 of your brief) | SECURITY.md (30 lines). Strong isolation and auth tests. | A threat model document. Adversarial tests for malicious payloads, oversized requests, enrollment abuse, invalid imports and log hygiene. Evaluate a Docker socket proxy for the orchestrator. Document crypto-erasure, logs, caches and the limits of what operators can see. | Essential |
| 3.7 | Root-cause slow provisioning under load (§26) | Observed 5–83 s locally, 7–8 s in CI. Test timeouts were raised. | Measure where the time goes (image start, PostGIS init, migrations) under bounded load and fix it or document it. No more timeout increases without a cause. | Essential |
| 3.8 | Production capacity recommendation (§26) | Per-event memory figures. | Conservative defaults derived from the k6 results (1.15), labelled as local measurements. | Essential |
| 3.9 | Real-environment validation | — | A real Azure deployment, DNS delegation, DNS-01 credentials, SMTP credentials, benchmarks on the actual VM, a live TTN/ChirpStack test, physical ESP32/Arduino/Pi tests. | ⛔ Needs your authorization, credentials or hardware |
| 3.10 | Final integrated acceptance (§30, §31) | Per-milestone tests (180 Vitest, 11 Playwright at S18). | One accelerated end-to-end run of the full researcher lifecycle across all protocols, a full regression run, visual checks, and the final §31 handoff. | Essential |

## 4. Optional improvements

These aren't required by the spec, or they go beyond what it literally asks.

- Individual Parquet download (2.10; Excel removed, SPEC §0.13).
- A basemap under the PDF report track plot (it currently says "no basemap"). Needs a tile-rendering approach that respects provider terms.
- A per-event cryptographic-erasure key for event volumes. The spec says "evaluate where practical", so an ADR is essential, but implementing it is optional.
- Researcher-visible dashboard-latency metric in Grafana (beyond k6 measurements).
- An in-app guided tour for the five-minute onboarding target (validating the target itself is essential, under 2.1).
- Alternative free map styles (for example Protomaps self-hosted tiles) as a fallback provider.
- Dependabot/Renovate configuration. This changes repo settings, so it needs your approval.

## 5. Recommended remaining milestones

The numbering continues after S18; S19 is this audit. The order follows dependencies: limits and alerts first (small and essential), then onboarding, which the simulator and benchmarks build on, then capacity, then hardening and deployment, which need the measurements.

| Milestone | Contents (items) | Depends on | Rough size | Acceptance (summary) |
|---|---|---|---|---|
| **S19 Audit** (this) | This file + REQUIREMENTS-AUDIT.md | — | done | Owner reviews scope |
| **S20 Beta limits and lifecycle gaps** | 1.1, 1.2, 2.11, 2.12, 2.15, ingestion rate limit (basic) | — | 2–3 days | Limits rejected by the API with tests. Preflight clear can't touch research rows (test). Signed receipt verifiable with a published key. Kill-mid-provisioning and kill-mid-destruction tests pass. |
| **S21 Alert engine** | 1.3, 1.4, 2.2, 2.3, 2.4 | S20 | 3–4 days | Each rule type has worker tests with hand-derived expectations. Cooldown, persistence, ack and resolve lifecycle. Late data never raises a current alert. Proximity uses a spatial index. Rule UI covers all types. |
| **S22 Device onboarding and SDKs** | 1.5–1.10 | S20 | 4–5 days | Enrollment token flow and abuse tests. Connectivity view. OpenAPI plus contract test. Python and JS SDKs pass integration tests against the stack in Docker. Examples marked validated or not hardware-validated. |
| **S23 Simulator, inspector, schema UI, wizard** | 1.11, 2.1, 2.5–2.9, 2.14 | S21, S22 | 4–5 days | A researcher starts, pauses and stops a simulation from the UI with no terminal; messages go through `ingest-core` under quotas. Inspector live. Wizard creates an event end to end (Playwright). Device panel charts. |
| **S24 Map tools** | 1.12 | S23 | 3–4 days | Layer switcher with unavailable states. Measure, draw circle and rectangle, import GeoJSON and KML (invalid-import tests). Clustering at 100 devices. Tile-failure fallback. Provider configuration documented. |
| **S25 Capacity and scheduling** | 1.13, 1.14, 2.13 | S20, S27 measurements for final numbers | 4–5 days | Calendar API and UI. Alternatives on 409. Waiting list. Cancel. Reserved vs opportunistic vs emergency rates with tests. Storage quota. Admin reservations view. |
| **S26 Design and UX pass** | 2.16–2.18, a11y and responsive tests | S23, S24 | 3–4 days (iterative) | Landing sections and SEO. Theme toggle. Axe passes with no serious violations. Screenshots reviewed at 3 sizes × 2 themes; defects fixed. |
| **S27 Benchmarks and optimization** | 1.15, 3.7, 3.8 | S22 (SDK/simulator load generator) | 3 days | k6 profile. All listed workloads recorded with method and environment. Provisioning cause identified. Capacity defaults justified. |
| **S28 Security hardening** | 3.5, 3.6, template consent check | S20–S25 | 3 days | Scans and SBOM in CI. Threat model. Adversarial test suite. Socket-proxy decision ADR. |
| **S29 Azure deployment preparation** | 1.16, 3.1–3.4 | S27, S28 | 3–4 days | Production compose validated in CI. Terraform `validate`/`plan` documented (never applied). Ansible syntax-checked. Runbooks, backups and launch checklist. |
| **S30 Portfolio and packages** | 2.19, 2.20, case study | S22, S27 | 2–3 days | README with diagrams and real benchmarks. Engineering case study. Self-contained package folders with READMEs. Publication steps documented, not executed. |
| **S31 Final integrated validation** | 3.10 | all | 2 days | Accelerated full-lifecycle acceptance run. Full suite green. Final handoff with the owner-only actions listed. |

**Total:** about 36–45 working days of effort at the pace of earlier milestones. S20 and S21 are the best value per day.

**What needs you:** the go-ahead for this scope and order; whether S26 (the visual identity pass) should be time-boxed; and, later, Azure, DNS, SMTP and map-provider credentials (3.9).
