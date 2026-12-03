# 0037. Azure deployment preparation

- Status: accepted
- Date: 2026-12-03
- Milestone: S29 (GAP-ANALYSIS 1.16, 3.1–3.4)

## Context

Production will run on one Azure VM (SPEC §0.11) at the 2 vCPU / 4 GB, 2-event target (ADR 0033). Until S29 there was only a Traefik production example. Nothing may be deployed, applied or published without the owner (SPEC §0.7, §0.12), so everything has to be validated offline.

## Decisions

1. **One production compose file, built on the VM.** `compose.production.yaml` uses the `runtime` image target (ADR 0036), drops Mailpit and every test/tooling service, publishes only Traefik's 80/443/8883, sets restart policies, memory/CPU/PID limits and log rotation on every service, and makes every secret a required variable (`${VAR:?}`), so a missing value fails before anything starts. Images are built from a checked-out commit on the VM and tagged `CONSPECTUS_VERSION`; no registry is involved (publishing images needs the owner).
2. **Invariants are code, not prose.** `scripts/check-production-compose.ts` reads the rendered config and fails on dev services, extra published ports, missing limits/restart/log rotation/no-new-privileges, unpinned images, socket mounts outside the orchestrator, dev defaults, `NODE_ENV` other than production or a non-`runtime` build. It is run by `scripts/security-scan.sh lint` and `scripts/infra-validate.sh`, and was checked against the dev compose file (33 violations found, as intended).
3. **The production image is tested with the whole suite.** `tests/compose.runtime.yaml` runs migrate, API, orchestrator and event workers on the `runtime` image while the test runner stays on the dev image.
4. **SMTP requires TLS in production.** New `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`; production uses STARTTLS-required (or implicit TLS on 465), verified certificates, TLS 1.2+, and nodemailer's file/URL access disabled (`apps/api/src/mail.ts`). Development is unchanged (Mailpit, no TLS).
5. **DNS-01 with the VM's managed identity.** Terraform gives the VM a system-assigned identity with DNS Zone Contributor on the delegated zone only, so no DNS secret is stored on the VM. A zone-scoped service principal remains the documented fallback.
6. **Terraform is plan-only and minimal.** One resource group, network, NSG (80/443/8883 public, SSH from the owner's CIDRs only, explicit deny), static IP, VM (Ubuntu 24.04, `Standard_B2s`, 64 GB Premium SSD), DNS zone with apex and wildcard records, role assignment. Provider pinned `azurerm ~> 4.64` (the 5.x line was released recently; moving to it is a separate change). Validated with `terraform fmt -check` and `validate`; state stays local unless the owner configures a backend.
7. **Ansible prepares, compose deploys.** The playbook only does host preparation (updates, Docker from its signed apt repository, ufw, SSH hardening, directories with the owners Traefik and Postgres need, backup timer). Syntax-checked in a container. Deployment stays a short, readable list of `docker compose` commands in DEPLOYMENT.md.
8. **Backups: control plane only.** Daily `pg_dump` (custom format, verified with `pg_restore --list` before it's kept), 14-day retention, run by a systemd timer through the compose `backup` service; research data is never backed up (it would undermine the deletion receipts). Restore drill restores into a network-less throwaway container. The runbook warns that restoring an older dump lets reconcile remove stacks the dump doesn't know. Off-host copies are an owner decision (Azure snapshots of a separate backup disk preferred over whole-VM backups, which would capture event volumes).

## Consequences

- Launch is a checklist of owner actions (DEPLOYMENT.md §9): credentials, DNS delegation, `terraform apply`, Ansible, first deploy, digest pinning, VM benchmarks.
- Production Traefik metrics aren't scraped (ping entrypoint on loopback); API and orchestrator metrics are.
- Forward-only migrations mean rollback across a migration is restore-from-backup; upgrades take a backup first.
- Not validated without the owner: Azure resources, Let's Encrypt issuance, SMTP delivery, real-VM performance.
