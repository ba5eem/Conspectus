# Threat model

Scope: the Conspectus platform as built through S28, deployed as one Docker host (one DigitalOcean Droplet, 1 vCPU / 2 GiB, SPEC §0.14) behind Traefik. This document lists what we protect, who we protect it from, where the trust boundaries are, and which control covers each threat. Controls name the code or test that enforces them; anything not enforced by code is marked **(procedure)** or **(accepted risk)**.

Companion documents: [SECURITY.md](../SECURITY.md) (security model per surface), [ADR 0036](adr/0036-security-hardening.md) (S28 decisions), [deletion-receipts.md](deletion-receipts.md).

## 1. Assets

| Asset | Where it lives | Why it matters |
|---|---|---|
| Research telemetry (payloads, positions, original payload text) | The event's own PostGIS container and volume | Primary confidentiality and integrity asset; may reveal people's movements. |
| Device, enrollment and integration tokens | Hashed (SHA-256) in the event DB | Write access to one event's data stream. |
| Sessions and sign-in codes | Hashed in the control DB; codes in email | Account takeover. |
| Event DB credentials | Encrypted (AES-256-GCM, `CONSPECTUS_MASTER_KEY`) in the control DB | Direct DB access to one event. |
| `CONSPECTUS_MASTER_KEY`, receipt signing key, DNS-01 identity, SMTP credentials | Host environment (`.env.production`, mode 600) | Decrypt every event credential; forge receipts; issue certificates; send mail as us. |
| Docker socket | Orchestrator container only | Root-equivalent control of the host. |
| Deletion receipts | Control DB, signed Ed25519 | Researchers rely on them as evidence of deletion. |
| Availability (capacity of 2 concurrent events) | Host CPU, memory, disk | A short event that misses its window is lost data. |

## 2. Actors

| Actor | Capability | Trust |
|---|---|---|
| Anonymous internet user | Landing, status, the free page, public event pages, demo, sign-in endpoints, ingestion endpoints (without valid tokens) | Untrusted |
| Device / gateway / LoRaWAN network server | Holds one device or integration token | Untrusted input, authenticated identity for one event |
| Researcher (event owner) | Their own events | Trusted for their events only |
| Collaborator (admin / observer) | Events they were invited to, by role | Trusted per role |
| Platform operator | Admin API: metadata, capacity, suspension | Trusted for operations, **not** for research payloads in the application |
| Host administrator | Shell / Docker on the server | Fully trusted; the application cannot defend against them (§6) |
| Compromised dependency or image | Code execution inside one container | Untrusted; contained by container hardening |

## 3. Trust boundaries and data flows

```
 Internet ──TLS──▶ Traefik (:443, :8883) ──▶ api (control network)
                                              │  REST / WebSocket / MQTT ingestion, live push, control plane
                                              ├──▶ control Postgres, Valkey, SMTP
                                              └──▶ event-N network ──▶ event-N PostGIS ◀── event-N worker
 orchestrator ──Docker socket──▶ Docker Engine (creates / destroys event-N stacks)
```

- **B1 Internet → Traefik.** Only Traefik publishes ports. TLS 1.2+, security headers, no access log.
- **B2 Traefik → api.** `X-Forwarded-For` is trusted only from Traefik's address; MQTT client IPs come from PROXY protocol on a proxy-only port.
- **B3 api → event databases.** The API joins each live event's internal network; each event DB has its own credentials. Event networks are `internal` (no egress).
- **B4 orchestrator → Docker.** The only socket holder. Inputs are event IDs and allowlisted images from config; never user-supplied strings.
- **B5 Event worker → its own DB.** The worker sees only its event network; it has no control-plane access.

## 4. Threats and controls (STRIDE per surface)

### 4.1 Ingestion (REST, WebSocket, MQTT, LoRaWAN, enrollment)

| Threat | Control | Evidence |
|---|---|---|
| S: forged device identity | Per-device random tokens, hashed, per event; revocation and rotation re-checked every 3 s on long-lived connections | `mqtt.test`, `websocket.test`, `onboarding.test` |
| S: token in URL leaks to logs | Tokens only in `Authorization` header or first WS frame; Fastify redacts `authorization` and `cookie` | `adversarial.test` (log hygiene) |
| T: cross-event write | Token lookup happens in the event's own DB; slug → event resolution before auth | `isolation.test` |
| T: prototype pollution via JSON | Fastify `onProtoPoisoning`/`onConstructorPoisoning` = error (default) | `adversarial.test` |
| T: SQL injection | Parameterized queries only (postgres.js tagged templates) | `adversarial.test` (SQL string stored as data) |
| D: oversized bodies / frames / batches | 2 MiB REST, 1 MiB control plane and WS frames, 16 KiB enrollment, 500 messages per batch | `adversarial.test` |
| D: message floods | Per-device and per-event 10 s windows, tier reporting interval, ingestion allowance, storage quota (507) | `beta-limits.test`, `capacity.test` |
| D: malformed or deeply nested JSON | Parser rejects malformed JSON; messages nested more than 32 levels are refused and never stored (iterative check, S28 fix for a stack overflow); schema validation per message | `adversarial.test`, `security.test` (unit) |
| E: enrollment abuse | Expiry, device limit, revocation, per-IP and per-token rate limits; QR codes are single-device and short-lived | `onboarding.test` |

### 4.2 Control plane and dashboards

| Threat | Control | Evidence |
|---|---|---|
| S: sign-in code brute force | 6 digits, 10 min, single use, lock after 5 attempts, per-email and per-IP limits | `auth.test` |
| S: session theft | 256-bit tokens, hashed, `HttpOnly`, `SameSite=Lax`, `Secure` in production, host-only cookie | `auth.test`, `routing.test` |
| S: App Store review code guessed | One configured address only; off unless an administrator switches it on; 10 attempts per 15 min across all clients; constant-time compare; every use audited; the account is an observer of a private review event with simulated data (I4) | `app-review.test` |
| I: iPhone guest location exposure | Opt-in per event with a stated purpose; positions only to people with access to that event; stopping, the owner's switch, removal and account deletion stop it on the next upload; the review event is private | `location.test`, `app-review.test` |
| S: stolen app session | 256-bit bearer token in the iOS Keychain (this device only), 30 days, revoked on sign-out and account deletion | `auth.test`, `account.test` |
| S: cross-site WebSocket hijacking (live push) | Session check before upgrade plus `Origin` check | `live.test` |
| E: horizontal access to other events | One access check (`access.ts`) on every event route; non-members get 404 | `collaborators.test`, `isolation.test` |
| E: observer escalation | Role required per route; observers can't export raw data or see tokens | `collaborators.test` |
| T: CSV formula injection in exports | `csvCell` prefixes formula-leading cells with `'` (S28: also `-2+3`-style formulas) | `telemetry.test` (unit), `adversarial.test` |
| T: invalid geometry / huge imports | Zod schemas, vertex and feature limits, PostGIS validity check, 2 MiB limit | `mapfeatures.test`, `adversarial.test` |
| T: stored XSS (names, notes, payload strings) | React escapes text; the only `dangerouslySetInnerHTML` is for server-made SVG charts, whose text is escaped by `charts.ts`; API returns JSON with `nosniff` | `security.test` (unit) |
| I: event existence leak | 404 for non-members; public pages expose only owner-selected fields | `public.test` |
| D: reservation abuse | 90-day horizon, 3 future, 5 cancellations per 30 days | `capacity.test` |

### 4.3 Orchestrator and containers

| Threat | Control | Evidence |
|---|---|---|
| E: user input reaches Docker | Images from allowlist; names and labels derived from IDs; no user-controlled mounts, env, commands or network modes | `specs.ts`, `specs.test` |
| E: container breakout from an event stack | Unprivileged, `no-new-privileges`, capabilities dropped, PID and memory limits, read-only where possible, internal networks | `specs.test` (unit), `lifecycle.test` |
| E: compromised orchestrator = host root | Accepted with mitigations; socket proxy evaluated in ADR 0036 | ADR 0036 |
| D: one event starves another | Per-event CPU and memory limits, admission control, background jobs one at a time | ADR 0033, ADR 0035 |
| R: deletion without proof | Destruction verifies each resource removal and signs an Ed25519 receipt | `lifecycle.test`, `beta-limits.test` |

### 4.4 Supply chain

| Threat | Control |
|---|---|
| Vulnerable dependency | `npm audit` (production deps gate on HIGH/CRITICAL), lockfile-only installs (`npm ci`), Trivy scan of the runtime image, CycloneDX SBOM (`scripts/security-scan.sh`) |
| Malicious install script | npm 11 install-script approval is not granted to any package; images build with `npm ci` |
| Dev tooling in production | `runtime` image target installs production dependencies only (no Vitest, Vite, Playwright, TypeScript) |
| Tampered scanner or base image | Scanner and base images pinned by version; pin by digest before production (procedure, S29 checklist) |
| Leaked secret in the public repo | gitleaks in CI and as a pre-commit check; Trivy secret scan in `security-scan.sh` |

## 5. Data handling: what is and isn't erased

- **Crypto-erasure.** Not used. Event data is deleted by removing the event's DB container and volume; event DB credentials are deleted from the control DB. Docker volume removal frees the blocks but doesn't overwrite them, so the receipt says "removed", not "securely wiped". At-rest encryption of the Droplet's disk is whatever DigitalOcean provides (check their current statement; it isn't configured by us); a later option is per-event encryption keys so destroying a key makes leftover blocks unreadable (not implemented; ADR 0036).
- **Logs.** Services log request method, route, status and timing, never request bodies, tokens, cookies or payload values (`adversarial.test` checks). Docker's json-file logs rotate at 3 × 10 MB per container. Event worker logs disappear with the container.
- **Caches.** Valkey holds rate-limit counters (hashed emails and IPs) and short-lived coordination keys only, no research data. Browsers cache only the app shell (service worker never caches API responses, ADR 0024).
- **Backups.** Only the control-plane database is backed up (S29). Research data is never backed up beyond its event's lifecycle.
- **Emails.** Sign-in codes and notifications contain no research data.

## 6. What operators and host administrators can see

- **Platform operators (admin UI):** account emails, event metadata (name, slug, schedule, state, counts, sizes), feedback they were sent, audit logs. Not payloads, positions, device tokens or DB credentials.
- **Host administrators (shell or Docker access):** everything. They can read container memory and volumes, the master key and therefore every event DB. The application cannot prevent this; restrict host access (deploy key only, root login disabled, rate-limited SSH) — see DEPLOYMENT.md.

## 7. Accepted risks and open items

| Item | Status |
|---|---|
| Orchestrator holds the Docker socket (root-equivalent) | Accepted with mitigations; socket proxy deferred (ADR 0036). |
| No WAF or DDoS protection in front of Traefik | Accepted for the beta; DigitalOcean's network-level DDoS protection only. |
| Single host: compromise of one container runtime bug affects all events | Accepted at this capacity target. |
| No forensic erasure of deleted volumes | Documented in receipts. |
| Real-environment validation (live LoRaWAN, hardware) | Needs owner credentials and hardware (GAP 3.9). |

## 8. Review cadence

Re-run `sh scripts/security-scan.sh` before every release, and review this document whenever a new external surface (protocol, import format, integration) is added.
