# ADR 0018: Public read-only events with explicit disclosure; separate dashboard and ingestion IP allowlists

Status: accepted (2026-12-01)

## Context
§9 asks for:
- private events by default, and public read-only events
- email allowlists (the collaborators of ADR 0017)
- optional IP/CIDR allowlists, with **separate** policies for dashboard access and device ingestion
- public access that never exposes credentials, private configuration, administrative controls or unrestricted exports
- clear disclosure of what becomes public
- client IPs taken only from a trusted reverse proxy

## Decision
- **Settings** (owner only, `PATCH /api/events/:id/visibility`, audited): `visibility` (private or public), `public_settings` (which schema fields' latest values are shown, and whether alerts are), `dashboard_cidrs` and `ingest_cidrs`. These are control-DB columns (migration `0003`), and empty lists mean unrestricted. Saving a dashboard list that excludes the owner's current address is refused (`would_lock_you_out`).
- **Public surface:**
  - A separate, login-free API `/api/public/events/<slug>` (metadata, disclosure) and `/state` (devices with their **measured** position, last-seen time and only the disclosed fields; optional alerts).
  - Threshold alerts on undisclosed fields lose their values ("Threshold alert on <device>").
  - It's rate-limited per IP (`PUBLIC_RATE_PER_MIN`, default 240), sent with `X-Robots-Tag: noindex`, and has short public caching.
  - There's no playback, export, schema, settings, team or credential access. Manual device locations count as configuration and aren't shown.
  - The SPA page `/p/<slug>` and the event host's `/` redirect there for public events. The owner's settings show the same disclosure list the public page shows.
- **Dashboard allowlist:** enforced inside `loadEventFor` (every member route and the live socket) and on the public API. It applies to everyone, owner included (403 `ip_not_allowed`).
- **Ingestion allowlist:** enforced where data enters: REST, WebSocket (at the upgrade and on every frame), the MQTT CONNECT and every publish (refused with CONNACK 5 "not authorized"), and LoRaWAN webhooks (the network server's addresses).
- **Client IP, never from client headers:**
  - HTTP: Fastify trusts `X-Forwarded-For` only from Traefik (ADR 0011), and Traefik overwrites it with the real peer.
  - **MQTT over TLS** through Traefik: the TCP service sends **PROXY protocol v1** to a dedicated broker listener (`MQTT_PROXY_PORT`, 1884) that only accepts the trusted proxy, parses the header and records the device's address.
  - Plain MQTT (1883, development only) uses the socket address.
- **Matching:** `node:net` `BlockList` (IPv4, IPv6, IPv4-mapped).

## Consequences
- Public pages poll every 5 s (no public WebSocket), which is enough for a read-only view and cache-friendly.
- A device behind carrier-grade NAT or with a changing mobile address may need a wide range; that's the researcher's choice.
- Changing an allowlist affects new requests and connections immediately. Existing MQTT and WebSocket sessions are re-checked on their next message or sweep.
