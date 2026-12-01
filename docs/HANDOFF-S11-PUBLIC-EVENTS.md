# S11 handoff: public events and IP allowlists

Date: 2026-12-01 · Part 1 of the "public and admin" group (scope agreed: four PRs) · Verified locally and in CI.

## What works

- **Settings tab (owner):**
  - **Visibility:** private (default) or public read-only. For a public event you pick which fields' latest values are shown and whether alerts are, and a live disclosure list shows exactly what anyone with the link will see.
  - **IP restrictions:** separate lists for the dashboard (including the public page) and for device ingestion (REST, WebSocket, MQTT, LoRaWAN). A list that would lock you out is refused. Every change is in the audit log.
- **Public page** `/p/<slug>` (and the event host's `/`):
  - Shows the map with measured positions, the devices table with only the disclosed values, optional alerts with undisclosed values redacted, and the disclosure.
  - No login, rate-limited, `noindex`. Nothing else is reachable without signing in.
- **Real client addresses everywhere:** HTTP through Traefik's forwarded header (spoofing is ignored), and MQTT over TLS through PROXY protocol on a dedicated, proxy-only broker port.

## Tests

- `tests/unit/ipallow.test.ts` (2): CIDR parsing, IPv4, IPv6 and mapped-address matching.
- `tests/integration/public.test.ts` (6) covers:
  - private by default
  - exact disclosure (hidden fields, manual locations, alert redaction, no tokens)
  - anonymous access to member APIs refused, and the event host redirect
  - owner-only settings, validation and lockout refusal
  - a dashboard allowlist that really denies the owner and the public page, and a spoofed `X-Forwarded-For` that's ignored both directly and through Traefik
  - the ingestion allowlist refusing REST, WebSocket, MQTT (direct and through the TLS proxy) and LoRaWAN, then allowing them
  - switching back to private
- Playwright: an anonymous visitor sees the public page with only the disclosed value.

## Decision

[ADR 0018](adr/0018-public-events-and-ip-allowlists.md).

## Limitations

- Public pages poll every 5 s and show no history.
- Open MQTT and WebSocket sessions see an allowlist change on their next message or sweep, not instantly.
- The public observer role is the anonymous page itself, not an account type.
