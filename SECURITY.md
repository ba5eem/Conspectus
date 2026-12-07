# Security

## Reporting

Please report vulnerabilities privately through GitHub Security Advisories on this repository rather than in public issues.

Threat model: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md). Hardening decisions (dependency triage, scans, production image, Docker socket): [ADR 0036](docs/adr/0036-security-hardening.md).

## Scans

```bash
sh scripts/security-scan.sh          # npm audit, Trivy scan + CycloneDX SBOM of the runtime image, hadolint, shellcheck, compose config
sh scripts/security-scan.sh gate     # the release gate CI enforces: HIGH/CRITICAL production findings fail unless excepted (ADR 0043)
```

Everything runs in containers; reports land in `artifacts/security/` (git-ignored). CI runs it report-only.

## Model

- **Authentication:** passwordless 6-digit email codes. Only the SHA-256 hash is stored; codes expire after 10 minutes, are single-use, and lock after 5 wrong attempts. Requests are rate-limited per email and per IP (Redis). Sessions are random 256-bit tokens in `HttpOnly`, `SameSite=Lax` cookies (`Secure` in production); only their hashes are stored server-side.
- **Authorization:** every event route resolves the caller's role on the server (`apps/api/src/access.ts`, ADR 0017): owner, event administrator or observer, with view, edit or own required per route. Non-members get 404 (no existence leak) and insufficient roles get 403. Observers can't export raw data or see token prefixes. Team changes are owner-only and audited. Device tokens (`cxd_…`) are random, stored hashed in the event's own DB, revocable, and only valid for that event.
- **MQTT:** device-token auth per connection (username = event slug). The topic ACL lets a device publish only to its own telemetry topic and subscribe only to its own ack topic. Wildcard, foreign and retained publishes are refused, and the payload limit is 1 MiB. Sessions are re-checked every 3 s, so a revoked or rotated token or a destroyed event disconnects the client. TLS on 8883 is terminated by Traefik (dev certificates come from `scripts/dev-certs.sh`, are git-ignored, and are never baked into images).
- **WebSocket ingestion:** the device token goes in the `Authorization` header of the upgrade request or in the first frame, never in the URL (so it can't leak into proxy or access logs). Unauthenticated sockets are closed after 5 s. No cookies are used, so cross-site WebSocket hijacking doesn't apply. Frames are capped at 1 MiB, 500 messages per frame and 16 frames awaiting acknowledgement per connection. Every frame and a 3 s sweep re-check the token and the event state, and a 30 s ping drops half-open connections. Production must serve it as `wss://` behind TLS (deployment milestone).
- **Live dashboard socket:** owner session cookie checked before the upgrade, plus an `Origin` check (our public origin or the request's Host) against cross-site WebSocket hijacking. Sessions and ownership are re-checked every 5 s, so logging out closes the socket. The event worker gains no new network access: change signals are Postgres NOTIFY inside the event's own DB. Limits: 20 dashboards per event, 200 total.
- **Reverse proxy and TLS:** Traefik is the only published HTTP(S) and MQTTS entry. It uses static file config and never gets the Docker socket. TLS 1.2 minimum. It adds `nosniff`, `X-Frame-Options: DENY` and a referrer policy (plus HSTS in production) and keeps no access log. The API trusts `X-Forwarded-For` only from Traefik's address (`TRUSTED_PROXY_HOSTS`), so per-IP rate limits can't be spoofed by other containers. Event subdomains serve only device ingestion and a redirect. Every control-plane and session route is 404 there, and the session cookie is host-only (no `Domain`), so it never reaches event hosts.
- **Exports and archives:** owner-only. Device tokens, token hashes, DB credentials, sessions and logs are never exported, and the tests scan every archive file for them. Archives live only in the event's own DB (no host paths), expire after 24 h, are capped by `ARCHIVE_MAX_MB`, and are destroyed with the event.
- **LoRaWAN integrations:** per-event integration tokens (`cxi_…`), hashed in the event DB, bound to one network-server kind, revocable and rotatable, never shown again or exported. Uplinks only reach devices registered with that DevEUI in that event. No user-supplied decoder code runs; only the network server's output or the built-in Cayenne LPP decoder is used.
- **Public events and IP allowlists:** events are private by default. A public page exposes only measured positions, owner-selected fields and optional alerts (values redacted for undisclosed fields); it's rate-limited and `noindex`. Dashboard and ingestion CIDR allowlists are enforced server-side on every surface, using client IPs only from the trusted proxy (HTTP forwarded header overwritten by Traefik; MQTT PROXY protocol on a proxy-only port). Lockout-causing dashboard lists are refused, and all changes are audited.
- **Platform administration:** operators are defined only in configuration (`PLATFORM_ADMIN_EMAILS`) and the admin API is 404 for everyone else. Operators see metadata, never research payloads or credentials, and every action is audited. The orchestrator's stats endpoint is read-only and requires a token derived from the master key. **Infrastructure access is different:** anyone with shell or Docker access to the server can read container data, and the application can't prevent that; restrict host access accordingly.
- **Status and feedback:** the public status page shows service names, states and uptime only, with no hostnames, versions or error text. Feedback diagnostics are opt-in, previewed, and limited by a strict server-side schema (no research data, tokens or telemetry can be attached), and paths lose their query strings and fragments.
- **Metrics and monitoring:** the metrics endpoints (API :9464, orchestrator :3001, Traefik :8082) are unauthenticated but reachable only on the internal control network; they're never published or proxied (a test checks the public port and Traefik). Labels carry route patterns, protocols, results, states and component names only, never slugs, event IDs, emails, device IDs, IPs or payload values (a test scans the scrapes for them). Event workers aren't scraped, so per-event networks stay closed. Prometheus and Grafana bind to loopback only. Grafana has no anonymous access and no sign-up, its outbound telemetry and update checks are off, and production must set `GRAFANA_ADMIN_PASSWORD` (ADR 0025).
- **Docker boundary:** only the orchestrator mounts the Docker socket. It runs a fixed set of lifecycle operations with allowlisted images and deterministic names and labels. No user input reaches image, command, mount, env or network options. Event containers run unprivileged with `no-new-privileges`, all capabilities dropped (DB: minimal set), memory and PID limits, on an internal network with no egress.
- **Secrets:** event DB passwords are encrypted with AES-256-GCM using `CONSPECTUS_MASTER_KEY`. The dev default in Compose is for local use only, and production must set its own. Never commit `.env` files. CI runs gitleaks.
- **Adversarial tests:** `tests/integration/adversarial.test.ts` sends prototype-pollution keys, malformed and deeply nested JSON, SQL and markup strings, oversized bodies, batches and WebSocket frames, XML with external entities, spreadsheet formulas, invalid geometry imports, and checks service logs for tokens, codes and payload values.
- **Data handling:** research payloads and auth secrets aren't logged (the Fastify logger redacts authorization and cookie headers, and telemetry bodies are never logged). Request bodies are size-limited, and batches are capped at 500 messages.
- **Deletion:** the receipt lists each resource removal that was actually verified. It doesn't claim forensic erasure. Docker volume deletion doesn't securely wipe disk blocks, and host-level backups or snapshots (none are configured in M1) would be out of scope for the receipt.

## Pre-commit secret scan

```bash
docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.21.2 detect --source /repo -v
```
