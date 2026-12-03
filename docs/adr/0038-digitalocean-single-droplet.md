# 0038. DigitalOcean single Droplet

- Status: accepted (supersedes the hosting parts of ADR 0037)
- Date: 2026-12-03
- Milestone: S29b

## Context

The owner moved production from Azure to DigitalOcean to keep a portfolio project affordable (SPEC §0.14). A $6 Droplet (1 GiB) with resizing for events was considered and rejected in favour of an always-on Premium Intel Droplet, 1 vCPU / 2 GiB / 70 GB (`s-1vcpu-2gb-intel`, about $16/month), so events can be booked at any time with no resize step or downtime. The owner created the Droplet and DNS and authorized setting it up over SSH and testing on it.

## Decisions

1. **Capacity: one research event plus the demo.** Measured idle control plane: 165 MiB (API 57, orchestrator 50, Postgres 27, Traefik 20, Valkey 10). With Ubuntu and Docker (~300 MiB), one demo scenario (~150–250 MiB) and one research event at its limits (DB 256 MiB + worker 256 MiB during reports and archives), the peak is ~1.1–1.2 GiB of 1.9 GiB, with 2 GiB swap. `MAX_CONCURRENT_EVENTS=1`. The single vCPU is the real limit: heavy jobs already run one at a time (ADR 0035), so ingestion is protected and dashboards may lag longer. Larger events: a reversible CPU/RAM-only resize.
2. **Build on the Droplet, copy source over SSH.** `git archive | ssh … tar -x`; images build in 2 min 9 s without swap. No registry (publishing images needs the owner) and no dependency on unpushed work being on GitHub. The Mac builds arm64, the Droplet is x86_64, so building there also avoids cross-compilation.
3. **Delegate only the subdomain.** Squarespace keeps `cyclebyte.dev`; three NS records delegate `conspectus.cyclebyte.dev` to DigitalOcean DNS (apex and wildcard A records, Resend mail records). Changing the whole domain's name servers was tried by mistake, took every other record offline, and was reverted.
4. **DNS-01 with a DNS-scoped DigitalOcean token** (`DO_AUTH_TOKEN`, entered by the owner through `scripts/set-secret.sh`). It can't be limited to one domain, so the docs recommend a dedicated DigitalOcean team. The managed-identity advantage of Azure is lost; this is the main security trade-off of the move.
5. **Wildcard certificate fixes found on the real server.** (a) Routers must list `domains` explicitly: a router-level `tls` block replaces the entrypoint's domains and Traefik can't derive names from `HostRegexp`, so only the apex was requested. (b) The apex and wildcard challenges share one TXT name; lego's propagation check never saw the second value (through public resolvers, then even through the authoritative servers), so it is disabled in favour of a fixed 90 s delay; Let's Encrypt validates against the authoritative servers itself. Issued in about 3½ minutes.
6. **Mail through Resend** over SMTP 587 with STARTTLS required; outbound SMTP is open on this Droplet. `compose.staging.yaml` (internal Mailpit, `SMTP_REQUIRE_TLS=false`) covers the period before provider credentials exist; the production checker rejects `SMTP_REQUIRE_TLS=false`.
7. **Host preparation by Ansible, first run as root.** It creates the `conspectus` deploy user from root's keys (passwordless sudo, docker group), adds swap, then disables root and password login. SSH stays open to any address but keys-only and rate-limited by ufw (home addresses change); Ansible uses one persistent connection because the rate limit (6 per 30 s) locked out a connection-per-task run.
8. **Production Valkey runs as uid 999.** With all capabilities dropped, its entrypoint can't switch users, so the container starts directly as the image's `valkey` user (found by the local production boot test).
9. **Public registration paused before first exposure.** Set in the database between migration and the first start of the API; operators are exempt.

## Consequences

- Terraform now describes the DigitalOcean resources and documents importing the console-created ones; it is still never applied by automation.
- Azure-specific work in ADR 0037 (managed identity, NSG, Azure DNS) is superseded; its compose, backup, secrets and validation decisions stand.
- Real-server numbers (lifecycle, benchmark) are recorded in TESTING.md as they're measured, labelled as DigitalOcean measurements.
