# Deployment

Production deployment is **stretch** and needs the owner's authorization. Nothing is deployed yet.

## Principles

- The production host is an **Azure** Linux VM (owner decision 2026-12-01, SPEC §0.11; about 2 vCPU / 4 GB). It needs only Docker and Docker Compose. No Node, Postgres or Redis on the host (Docker-only, ADR 0001).
- Only the reverse proxy is published (80/443). Database, Redis and internal ports are never exposed.
- Set real values for `CONSPECTUS_MASTER_KEY`, `SESSION_SECRET`, SMTP settings and `PUBLIC_BASE_URL` in an untracked `.env` on the server.
- Capacity target: 2 concurrent events (`MAX_CONCURRENT_EVENTS=2`).

## Domains and TLS

Routing and TLS work in development (S4, ADR 0011). The production pieces below are prepared but **not validated against a real server**.

- App: `conspectus.cyclebyte.dev`; events: `<slug>.conspectus.cyclebyte.dev`. Set `PUBLIC_BASE_URL=https://conspectus.cyclebyte.dev`; event, ingestion, WebSocket and MQTTS URLs are derived from it.
- **DNS:** DNS for `cyclebyte.dev` is at Squarespace, which has no usable API for DNS-01 challenges. Create an Azure DNS zone `conspectus.cyclebyte.dev` and delegate it with NS records at Squarespace (Azure lists the four name servers for the zone). In the zone, create `A @` and `A *` records pointing at the VM's public IP. Only the wildcard record is needed for events; nothing per event.
- **Certificate:** Traefik's ACME DNS-01 challenge with the **Azure DNS** provider (`azuredns`) issues one wildcard certificate (`conspectus.cyclebyte.dev` + `*.conspectus.cyclebyte.dev`). Config: `infrastructure/traefik/production/`. Traefik needs, in an untracked environment file:
  - either a managed identity on the VM with the **DNS Zone Contributor** role on that zone only (`AZURE_AUTH_METHOD=msi`, plus `AZURE_SUBSCRIPTION_ID` and `AZURE_RESOURCE_GROUP`)
  - or a service principal limited to that zone (`AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`)
  - `TRAEFIK_CERTIFICATESRESOLVERS_LETSENCRYPT_ACME_EMAIL`: the ACME contact
  - a persistent volume at `/letsencrypt` (`acme.json`, mode 600)

  A managed identity is preferred, because no secret is stored on the VM.
- **Network security group:** allow inbound 80, 443 and 8883 only (plus SSH from the owner's IP).
- **Ports:** publish 80 (redirects to https), 443 and 8883 (MQTTS) from Traefik only. In production, do not publish the API's plain MQTT port 1883.
- **Headers:** the production example adds HSTS (1 year, include subdomains) to the dev headers (nosniff, frame deny, referrer policy).
- **Proxy trust:** keep `TRUSTED_PROXY_HOSTS=traefik` on the API, so rate limits see client IPs and only Traefik can set `X-Forwarded-For`.
- The owner provides the Azure DNS zone delegation and the DNS-01 identity when deployment work starts.

## Infrastructure as code (planned)

Terraform (Azure network security group and DNS records in the delegated zone) and Ansible (Docker, firewall, SSH hardening) come with **plan-only** instructions. They are never applied by automation.
