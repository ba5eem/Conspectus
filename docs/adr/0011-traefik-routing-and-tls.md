# ADR 0011: Traefik with wildcard routing to the API, host-based event resolution, TLS at the proxy

Status: accepted (2026-12-01). Complements ADR 0006 (path-based routing stays as a compatible form).

## Context
§0.6 fixes the domains (`conspectus.cyclebyte.dev`, `<slug>.conspectus.cyclebyte.dev`; locally `conspectus.localhost` and `<slug>.conspectus.localhost`). §8 asks for wildcard DNS, dynamic routing and automated TLS instead of per-event records. §9 asks for cookie and session restrictions across event subdomains. AGENTS.md allows the Docker socket only in the orchestrator. Devices hold long-lived WebSocket and MQTT connections (ADRs 0008, 0009).

## Decision
- **Traefik v3 with the file provider only.** It routes every host to `api:3000` (`PathPrefix(/)`) and terminates TLS. The Docker provider was rejected because it needs the socket. Per-event routers were rejected because the API can resolve the host itself, so a new event needs no proxy change, DNS record or certificate.
  - Traefik runs as uid 65534, with a read-only rootfs and all capabilities dropped, on high container ports.
- **Host resolution in the API** (Fastify `rewriteUrl`, `hosts.ts`):
  - `<slug>.<base>` serves only `POST /api/v1/telemetry`, `GET /api/v1/ws` (upgrade) and `/healthz`.
  - `/` redirects to `<app>/app/e/<slug>`, where the SPA looks up the signed-in owner's event. Everything else is 404, including the control-plane API, session routes and SPA routes.
  - Reserved or nested labels are 404. Other hosts (`api`, `traefik`, `localhost`) behave like the app host, which keeps internal calls and the path-based ingestion form working.
- **Cookies:** the session cookie stays host-only (no `Domain`), so browsers never send it to event hosts. Event hosts can't serve session routes anyway.
- **TLS:** one wildcard certificate at Traefik, TLS 1.2 minimum.
  - Dev: `scripts/dev-certs.sh` creates a local CA and a server cert for `conspectus.localhost`, `*.conspectus.localhost`, `localhost`, `traefik` and `api`. The CA is kept across runs so it can be trusted once.
  - Production example (`infrastructure/traefik/production/`): Let's Encrypt DNS-01 with Azure DNS (§0.11; the owner moved hosting from DigitalOcean to Azure on 2026-12-01), HTTP→HTTPS redirect, HSTS. Not validated until deployment.
  - MQTTS is a Traefik TCP router (TLS termination, any SNI) to the broker's plain port 1883. The broker's own TLS listener remains in code but is unused in Compose.
- **Timeouts:** Traefik v3 defaults `readTimeout` to 60 s, which cut idle WebSockets and MQTT sessions. The web, websecure and mqtts entrypoints set `readTimeout: 0` with a 180 s `idleTimeout`. Size limits remain enforced by the API.
- **Client IPs:** Fastify `trustProxy` trusts `X-Forwarded-For` only from the resolved addresses of `TRUSTED_PROXY_HOSTS` (Traefik), so per-IP rate limits see real clients and other containers can't spoof them.
- **Security headers** at Traefik: `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`. HSTS is production-only.
- **No access log:** it would put event slugs and client IPs into shared logs.

## Consequences
- One more control-plane container (about 22 MiB measured, limit 96 MiB). The API port is no longer published; HTTP(S) and MQTTS go through Traefik. Plain MQTT 1883 stays published on localhost for development only.
- Event URLs (`eventUrl`, `ingestUrl`, `websocketUrl`, MQTTS) are derived from `PUBLIC_BASE_URL`, so production only changes that variable.
- Dev HTTPS shows a certificate warning unless the local CA is trusted. HTTP on :8080 keeps working without it.
- `readTimeout: 0` gives up Traefik's slow-request protection on those entrypoints. The API's body limits and the per-connection limits on WebSocket and MQTT remain. Revisit with a header-timeout option if abuse appears.
