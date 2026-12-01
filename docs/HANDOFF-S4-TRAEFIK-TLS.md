# S4 handoff: Traefik routing and TLS

Date: 2026-12-01 · Scope: the S4 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works (development)

| Address | What |
|---|---|
| `http://conspectus.localhost:8080` | app (via Traefik) |
| `https://conspectus.localhost:8443` | app over TLS |
| `http(s)://<slug>.conspectus.localhost:8080/8443` | event host: `/` opens that event's dashboard (sign-in required, owner only) |
| `POST https://<slug>.conspectus.localhost:8443/api/v1/telemetry` | REST ingestion on the event host (same semantics as before) |
| `wss://<slug>.conspectus.localhost:8443/api/v1/ws` | WebSocket ingestion on the event host |
| `mqtts://<slug>.conspectus.localhost:8883` | MQTT over TLS (Traefik terminates TLS); username = slug, password = device token |
| `mqtt://localhost:1883` | plain MQTT, development only |

- **First time:** run `sh scripts/dev-certs.sh`. It creates a local CA and a wildcard certificate in `infrastructure/dev-certs/` (git-ignored). Trust `ca.crt` in your OS or browser to avoid HTTPS warnings, or use `curl --cacert infrastructure/dev-certs/ca.crt`. Browsers and curl resolve `*.localhost` to 127.0.0.1 without any hosts-file change.
- **No per-event setup:** a new event's subdomain works as soon as the event exists. The event's Data tab shows its address and endpoints.
- **Event hosts expose nothing else:** the control-plane API, session routes and SPA pages all return 404 there, and the session cookie is host-only.
- **Compatibility:** path-based ingestion (`/api/v1/ingest/<slug>/telemetry|ws`) on the app host still works.
- **Proxy security:**
  - Traefik has no Docker socket, runs non-root with a read-only filesystem and no access log, and enforces TLS 1.2+.
  - It adds the nosniff, frame-deny and referrer-policy headers.
  - Only Traefik may set `X-Forwarded-For`.
- **Long-lived connections:** idle WSS and MQTTS connections through Traefik stay open (verified at 65 s; Traefik's default would cut them at 60 s).

## Production (prepared, not validated)

`infrastructure/traefik/production/` has the Let's Encrypt DNS-01 (Azure DNS since the owner's 2026-12-01 hosting decision) wildcard configuration, the HTTP→HTTPS redirect, HSTS and SNI-restricted MQTTS. DEPLOYMENT.md lists what the owner must provide when deployment starts: the delegation of `conspectus.cyclebyte.dev` to an Azure DNS zone, a zone-scoped managed identity or service principal, and an ACME email.

## Tests

- `tests/integration/routing.test.ts`: 7 tests through Traefik, including one deliberate 65 s idle test.
- `tests/unit/hosts.test.ts`: 4 tests.
- The MQTT TLS test now runs through Traefik.
- Full suite: 85/85; Playwright: 3/3.
- Traceability: `docs/TRACEABILITY.md` § S4.

## Decision

[ADR 0011](adr/0011-traefik-routing-and-tls.md): wildcard routing to the API (no per-event routes), host resolution in the API, TLS terminated at Traefik with one wildcard certificate, timeouts raised for long-lived connections, and proxy-only `X-Forwarded-For`.

## Limitations

- The production config hasn't run against a real server, ACME or DNS. It's marked ⚠️ in traceability.
- Dev HTTPS warns until you trust the local CA. The Playwright tests still use the API directly (`api:3000`); routing through the proxy is covered by integration tests rather than a browser.
- `readTimeout: 0` on the proxy entrypoints trades away Traefik's slow-request protection in exchange for long-lived device connections (see the ADR).
- `www.conspectus.localhost` returns 404 rather than redirecting to the app.
