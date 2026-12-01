# Deployment

Production deployment is **stretch** and needs the owner's authorization. Nothing is deployed yet.

## Principles

- The production host (an existing DigitalOcean Ubuntu VM, 2 vCPU / 4 GB) needs only Docker and Docker Compose. No Node, Postgres or Redis on the host (Docker-only, ADR 0001).
- Only the reverse proxy is published (80/443). Database, Redis and internal ports are never exposed.
- Set real values for `CONSPECTUS_MASTER_KEY`, `SESSION_SECRET`, SMTP settings and `PUBLIC_BASE_URL` in an untracked `.env` on the server.
- Capacity target: 2 concurrent events (`MAX_CONCURRENT_EVENTS=2`).

## Domains and TLS (planned)

- App: `conspectus.cyclebyte.dev`; events: `<slug>.conspectus.cyclebyte.dev`.
- DNS for `cyclebyte.dev` is at Squarespace, which has no usable API for DNS-01 challenges. Plan: delegate the `conspectus.cyclebyte.dev` subdomain to DigitalOcean DNS with NS records at Squarespace, then use Traefik's DNS-01 challenge with a DigitalOcean API token to issue a wildcard certificate for `*.conspectus.cyclebyte.dev`.
- The owner provides the delegation and the token when deployment work starts.

## Infrastructure as code (planned)

Terraform (firewall and DNS records in the delegated zone) and Ansible (Docker, firewall, SSH hardening) come with **plan-only** instructions. They are never applied by automation.
