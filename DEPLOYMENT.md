# Deployment runbook (DigitalOcean)

**Status:** live at <https://conspectus.cyclebyte.dev> since 2026-12-03 (S29b, ADR 0038), with researcher registration paused until the owner opens it. This runbook is what was actually done, so it doubles as the rebuild procedure. Owner-only steps (accounts, DNS, tokens, payment) are marked **(owner)**.

## 1. Shape of the deployment

- One **DigitalOcean Droplet**: Premium Intel, 1 vCPU / 2 GiB / 70 GB NVMe (`s-1vcpu-2gb-intel`), Ubuntu 24.04, region `sfo2`, about $16/month. 2 GiB swap.
- Capacity: **one research event plus the public demo** (ADR 0038). A CPU/RAM-only resize to a larger size is reversible if bigger events are needed; a disk resize is not.
- `compose.production.yaml`: Traefik (the only published ports: 80, 443, 8883), API, orchestrator, control Postgres, Valkey; optional `monitoring` profile (loopback only) and the `backup` job. Per-event stacks are created by the orchestrator.
- Images are **built on the Droplet** from a copied source tree (2 min 9 s measured); nothing goes through a registry.
- DNS: only `conspectus.cyclebyte.dev` is delegated from Squarespace to DigitalOcean with three NS records; the rest of `cyclebyte.dev` (website, other CNAMEs, mail) stays at Squarespace. In the DigitalOcean zone: `A @` and `A *` → the Droplet, plus the Resend mail records.
- TLS: one Let's Encrypt certificate for `conspectus.cyclebyte.dev` + `*.conspectus.cyclebyte.dev`, issued by Traefik with the DNS-01 challenge through a DNS-scoped DigitalOcean token.
- Mail: Resend (SMTP on 587 with STARTTLS), sender `no-reply@conspectus.cyclebyte.dev`.

## 2. Accounts and credentials (owner)

| Need | Used for | Where it goes |
|---|---|---|
| DigitalOcean account | Droplet, firewall, DNS | — |
| DigitalOcean token, scope **domain** (create/read/update/delete), ≥ 1 year | DNS-01 certificate renewals | Server: `scripts/set-secret.sh DO_AUTH_TOKEN` |
| Squarespace DNS access for `cyclebyte.dev` | NS delegation of the subdomain | Squarespace console |
| Resend account, domain `conspectus.cyclebyte.dev` verified | Sign-in codes and notifications | Server: `scripts/set-secret.sh SMTP_USER` / `SMTP_PASSWORD` |
| A dedicated SSH key (`~/.ssh/conspectus_deploy`) | Deploy user access | Added to the Droplet at creation |
| Operator email | Platform admin login, ACME contact | `.env.production` (`PLATFORM_ADMIN_EMAILS`, `ACME_EMAIL`) |

The DNS token can't be limited to one domain: it can edit every domain in the DigitalOcean account. Keep this project in its own DigitalOcean team if the account holds other important domains (docs/SECRETS.md).

## 3. Create the Droplet and DNS (owner)

1. Create the Droplet in the console (size, region and image as in §1), adding the deploy SSH key. Optional: a Cloud Firewall allowing 22, 80, 443, 8883 inbound (ufw on the host enforces the same). `infrastructure/terraform` describes the same resources and can import them (its README).
2. DigitalOcean → Networking → Domains → add **`conspectus.cyclebyte.dev`** (the subdomain). Create `A @` and `A *` → the Droplet IP, TTL 300.
3. Squarespace → `cyclebyte.dev` → DNS → custom records: three **NS** records, host `conspectus`, values `ns1.digitalocean.com`, `ns2.digitalocean.com`, `ns3.digitalocean.com`. **Do not change the domain's name servers**: that moves the whole domain and takes every other record offline (this happened once during setup and was reverted).
4. Check: `dig +short conspectus.cyclebyte.dev` and `dig +short anything.conspectus.cyclebyte.dev` both return the Droplet IP.
5. Resend: add the domain `conspectus.cyclebyte.dev` and create its DKIM/SPF/DMARC records **in the DigitalOcean zone** (that subdomain is no longer answered by Squarespace).

## 4. Prepare the Droplet (Ansible)

From the Mac, with the playbook in a container ([infrastructure/ansible/README.md](infrastructure/ansible/README.md)). First run as root; it creates the `conspectus` deploy user with root's keys and passwordless sudo, then disables root and password login:

```bash
cd infrastructure/ansible && cp inventory.example.ini inventory.ini    # Droplet IP; git-ignored
docker run --rm -it -v "$PWD:/ansible" -w /ansible -v "$HOME/.ssh/conspectus_deploy:/keys/id:ro" alpine/ansible:2.21.0 \
  sh -c 'install -m 600 /keys/id /tmp/id && ansible-playbook site.yml --private-key /tmp/id -e ansible_user=root'
```

It adds 2 GiB swap, upgrades packages, enables unattended security upgrades, installs Docker from Docker's repository (log rotation, live restore), enables ufw (SSH rate-limited, 80/443/8883), hardens SSH, creates `/opt/conspectus` and the ACME and backup directories, and installs the daily backup timer. Later runs use the deploy user (drop `-e ansible_user=root`). ufw allows 6 new SSH connections per 30 s per address; Ansible uses one persistent connection for that reason.

## 5. First deployment

From the Mac (the source isn't pulled from GitHub, so unpushed work can be deployed too):

```bash
git archive --format=tar HEAD | ssh -i ~/.ssh/conspectus_deploy conspectus@<ip> 'tar -x -C /opt/conspectus'
ssh -i ~/.ssh/conspectus_deploy conspectus@<ip> "echo $(git rev-parse --short HEAD) > /opt/conspectus/VERSION"
```

On the Droplet (`ssh -i ~/.ssh/conspectus_deploy conspectus@<ip>`, then `cd /opt/conspectus`):

```bash
sh scripts/init-production-env.sh https://conspectus.cyclebyte.dev   # generates master key, DB and Grafana passwords
# set ACME_EMAIL, PLATFORM_ADMIN_EMAILS, SMTP_HOST=smtp.resend.com, SMTP_PORT=587 in .env.production
```

**(owner)** From your own terminal, enter the provider secrets at a hidden prompt, and copy the master key into your password manager:

```bash
ssh -t -i ~/.ssh/conspectus_deploy conspectus@<ip> 'cd /opt/conspectus && sh scripts/set-secret.sh DO_AUTH_TOKEN'
ssh -t -i ~/.ssh/conspectus_deploy conspectus@<ip> 'cd /opt/conspectus && sh scripts/set-secret.sh SMTP_USER'
ssh -t -i ~/.ssh/conspectus_deploy conspectus@<ip> 'cd /opt/conspectus && sh scripts/set-secret.sh SMTP_PASSWORD'
ssh -i ~/.ssh/conspectus_deploy conspectus@<ip> 'grep ^CONSPECTUS_MASTER_KEY= /opt/conspectus/.env.production'
```

Build and start, pausing public registration **before** the site is reachable (operators can always sign in):

```bash
dc() { docker compose -f compose.production.yaml --env-file .env.production "$@"; }
dc build
dc up -d --wait postgres redis && dc run --rm migrate
dc exec -T postgres psql -U conspectus -d conspectus -c \
  "INSERT INTO platform_settings (key, value, updated_by) VALUES ('registrationsPaused', 'true', 'deploy') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
dc up -d --wait
```

Without SMTP credentials yet, add `-f compose.staging.yaml` to every command: sign-in mail then goes to an internal Mailpit (`ssh -L 8025:127.0.0.1:8025 …`).

The certificate appears within a few minutes (`dc logs traefik | grep -i acme`). Smoke test from anywhere:

```bash
curl -fsS https://conspectus.cyclebyte.dev/healthz
curl -fsS https://test.conspectus.cyclebyte.dev/healthz            # wildcard
echo | openssl s_client -connect conspectus.cyclebyte.dev:8883 -servername test.conspectus.cyclebyte.dev 2>/dev/null | openssl x509 -noout -issuer
```

Open registration when ready: admin dashboard → Settings → untick "Pause new registrations".

## 6. Upgrades and rollback

```bash
# Mac: copy the new source (§5), then on the Droplet:
sh scripts/backup.sh
sed -i "s/^CONSPECTUS_VERSION=.*/CONSPECTUS_VERSION=$(cat VERSION)/" .env.production
dc build && dc up -d --wait
```

Prefer a time with no live event (admin dashboard). `migrate` runs before the API and orchestrator start; live event stacks keep running on the image they were created with; devices reconnect (SDKs retry, REST devices buffer). Rollback: copy the previous source, set `CONSPECTUS_VERSION` back (old images are still on the Droplet) and `up -d --wait`. Across a migration, restore the pre-upgrade backup instead (docs/BACKUPS.md, read its warning). Remove old `conspectus/*` image versions now and then; 70 GB is plenty but not infinite.

## 7. Troubleshooting

| Symptom | Check |
|---|---|
| "TRAEFIK DEFAULT CERT", or event subdomains refused (`unrecognized name`) | `dc logs traefik | grep -iE "acme|Unable"`. The routers must request both names (`domains` in `infrastructure/traefik/production/dynamic.yml`); DNS-01 waits a fixed 90 s instead of lego's propagation check, which timed out on the second TXT value. A missing token, or one without the domain scope, also shows here. Let's Encrypt rate-limits repeated failures. |
| Sign-in emails don't arrive | `dc logs api | grep -i smtp`; Resend dashboard (domain verified, logs). Production requires TLS on 587. |
| `api` unhealthy at start | `dc logs migrate`, `dc logs api` (the config refuses the development master key in production). |
| Valkey won't start | It must run as uid 999 with capabilities dropped (`user: "999:1000"` in the compose file). |
| SSH refused for a while | ufw rate limit (6 per 30 s): wait a minute without retrying. Root login is disabled; use the deploy user. |
| Event stuck in provisioning | Admin dashboard → Resources; `dc logs orchestrator`; `df -h`. |
| Ingestion 503 `infrastructure_protection` | Disk under 5 % free or a processing backlog (ADR 0031). |
| Memory pressure | `free -m`, `docker stats`. The size fits one research event plus the demo; resize (CPU/RAM only) for more. |

## 8. Costs

| Item | Approximate cost | Control |
|---|---|---|
| Droplet `s-1vcpu-2gb-intel` | ~$16/month (hourly, capped monthly) | Resize CPU/RAM only for big events, back down after |
| DigitalOcean DNS | Free | — |
| Let's Encrypt | Free | — |
| Resend | Free tier (sign-in codes are a few per day) | — |
| Optional Droplet backups | +20 % of the Droplet price | See docs/BACKUPS.md before enabling (would include event data) |

Set a billing alert in DigitalOcean (Billing → Alerts).

## 9. Launch checklist

- [x] Droplet, DNS delegation, wildcard certificate (443 and 8883), Resend domain verified.
- [x] Ansible applied: root and password login refused, ufw active, unattended upgrades, swap, backup timer.
- [x] `.env.production` mode 600; provider secrets entered by the owner.
- [ ] Master key copied into a password manager (owner).
- [ ] Sign-in email received through Resend (owner signs in once).
- [ ] Full event lifecycle over the public URL (REST, WebSocket, MQTTS), destroyed, receipt verified.
- [ ] Free-tier benchmark against the Droplet; capacity defaults confirmed.
- [ ] Restore drill on the Droplet after the first scheduled backup.
- [ ] Third-party images pinned by digest; `scripts/security-scan.sh` on the server's build.
- [ ] Billing alert set (owner).
- [ ] Privacy notice and terms reviewed (owner); then open registration.
- [ ] Optional: live LoRaWAN network server test, physical devices.
