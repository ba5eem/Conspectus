# Deployment

Production deployment is **stretch** and needs the owner's authorization. Nothing is deployed yet.

## Principles

- The production host (an existing DigitalOcean Ubuntu VM, 2 vCPU / 4 GB) needs only Docker and Docker Compose. No Node, Postgres or Redis on the host (Docker-only, ADR 0001).
- Only the reverse proxy is published (80/443). Database, Redis and internal ports are never exposed.
- Set real values for `CONSPECTUS_MASTER_KEY`, `SESSION_SECRET`, SMTP settings and `PUBLIC_BASE_URL` in an untracked `.env` on the server.
- Capacity target: 2 concurrent events (`MAX_CONCURRENT_EVENTS=2`).

## Domains and TLS

Routing and TLS work in development (S4, ADR 0011). The production pieces below are prepared but **not validated against a real server**.

- App: `conspectus.cyclebyte.dev`; events: `<slug>.conspectus.cyclebyte.dev`. Set `PUBLIC_BASE_URL=https://conspectus.cyclebyte.dev`; event, ingestion, WebSocket and MQTTS URLs are derived from it.
- **DNS:** DNS for `cyclebyte.dev` is at Squarespace, which has no usable API for DNS-01 challenges. Delegate `conspectus.cyclebyte.dev` to DigitalOcean DNS with NS records at Squarespace. In the delegated zone, create `A conspectus.cyclebyte.dev` and `A *.conspectus.cyclebyte.dev` pointing at the server. Only the wildcard record is needed for events; nothing per event.
- **Certificate:** Traefik's ACME DNS-01 challenge with the DigitalOcean provider issues one wildcard certificate (`conspectus.cyclebyte.dev` + `*.conspectus.cyclebyte.dev`). Config: `infrastructure/traefik/production/`. Traefik needs, in an untracked environment file:
  - `DO_AUTH_TOKEN`: a DigitalOcean API token limited to DNS write access
  - `TRAEFIK_CERTIFICATESRESOLVERS_LETSENCRYPT_ACME_EMAIL`: the ACME contact
  - a persistent volume at `/letsencrypt` (`acme.json`, mode 600)
- **Ports:** publish 80 (redirects to https), 443 and 8883 (MQTTS) from Traefik only. In production, do not publish the API's plain MQTT port 1883.
- **Headers:** the production example adds HSTS (1 year, include subdomains) to the dev headers (nosniff, frame deny, referrer policy).
- **Proxy trust:** keep `TRUSTED_PROXY_HOSTS=traefik` on the API, so rate limits see client IPs and only Traefik can set `X-Forwarded-For`.
- The owner provides the delegation and the token when deployment work starts.

## Infrastructure as code (planned)

Terraform (firewall and DNS records in the delegated zone) and Ansible (Docker, firewall, SSH hardening) come with **plan-only** instructions. They are never applied by automation.
