# Deployment runbook (Azure)

**Status:** prepared and validated offline (S29, ADR 0037). **Nothing has been deployed.** Every step that creates or changes cloud resources, DNS or a server is for the owner to run, with their credentials, when they decide to launch.

What was validated locally: the production compose file (invariant checker, plus a full local boot of the stack, `scripts/production-smoke.sh`, with a throwaway certificate standing in for Let's Encrypt), the full test suite on the production `runtime` image, the backup job and the restore drill, `terraform validate`, and `ansible-playbook --syntax-check`. What can't be validated without you: Azure resources, DNS delegation, Let's Encrypt issuance, SMTP delivery, real-VM performance (see §9).

## 1. Shape of the deployment

- One **Azure Linux VM** (Ubuntu 24.04, `Standard_B2s`: 2 vCPU / 4 GiB, 64 GB Premium SSD), Docker Engine + Compose plugin. Nothing else on the host (Docker-only, ADR 0001).
- `compose.production.yaml`: Traefik (only published ports: 80, 443, 8883), API, orchestrator, control Postgres, Valkey; optional `monitoring` profile (loopback only) and the `backup` job. Per-event stacks are created by the orchestrator.
- Images are **built on the VM** from a checked-out commit (`docker compose build`); nothing is pushed to a registry.
- DNS: `conspectus.cyclebyte.dev` delegated from Squarespace to an **Azure DNS zone**; `A @` and `A *` point at the VM. One wildcard certificate via Traefik **DNS-01** with the VM's **managed identity** (DNS Zone Contributor on that zone only).
- Capacity target: 2 concurrent events (ADR 0033).

## 2. Prerequisites (owner)

| Need | Used for |
|---|---|
| Azure subscription with rights to create a resource group, VM, network, DNS zone and a role assignment | Terraform (§3) |
| Access to the Squarespace DNS settings for `cyclebyte.dev` | NS delegation (§4) |
| An SMTP provider account (STARTTLS on 587 or TLS on 465) with a verified sender for `conspectus.cyclebyte.dev` | Sign-in codes, notifications |
| Your public IP address (CIDR) | SSH allowlist |
| An SSH key pair | VM login |
| Optional: satellite/terrain tile provider keys | Map layers (`docs/map-providers.md`) |

## 3. Create the infrastructure (Terraform, plan first)

See [infrastructure/terraform/README.md](infrastructure/terraform/README.md). In short, from a machine with Docker and an `az login` session:

```bash
cd infrastructure/terraform
cp terraform.tfvars.example terraform.tfvars   # subscription, SSH key, your CIDR
docker run --rm -it -v "$PWD:/tf" -w /tf -v "$HOME/.azure:/root/.azure" hashicorp/terraform:1.17.3 init
docker run --rm -it -v "$PWD:/tf" -w /tf -v "$HOME/.azure:/root/.azure" hashicorp/terraform:1.17.3 plan -out tfplan
# review the plan; apply only if you choose to:
docker run --rm -it -v "$PWD:/tf" -w /tf -v "$HOME/.azure:/root/.azure" hashicorp/terraform:1.17.3 apply tfplan
```

Creates: resource group, VNet/subnet, NSG (80/443/8883 from the internet, 22 from your CIDR only, deny the rest), static public IP, NIC, the VM with a system-assigned managed identity, the DNS zone with `@` and `*` A records, and the DNS Zone Contributor role assignment. Outputs: `public_ip`, `dns_zone_name_servers`, `traefik_env`.

**External costs** (prices change; confirm in the Azure pricing calculator before applying):

| Item | Driver | Control |
|---|---|---|
| VM `Standard_B2s` | Hours running | The main cost. A 1- or 3-year reservation lowers it; stopping (deallocating) the VM stops compute charges but takes the service offline. |
| OS disk, 64 GB Premium SSD | Provisioned size | `os_disk_size_gb`; Standard SSD is cheaper and slower (provisioning is disk-bound, ADR 0033). |
| Standard static public IP | Hours | Needed for stable DNS. |
| Azure DNS zone | Per zone per month + queries | One zone; wildcard record, nothing per event. |
| Outbound bandwidth | GB egress | Dashboards and exports; the free tier's 10 s interval keeps telemetry small. |
| SMTP provider | Messages per month | Sign-in codes and notifications only. |
| Optional: Azure Backup / snapshots, Blob storage | GB stored | Control-plane dumps are a few MB. |
| Let's Encrypt | Free | — |

Set an **Azure budget with an email alert** on the resource group (Cost Management → Budgets) when the resources are created; it isn't in the Terraform because the alert address is personal.

## 4. Delegate DNS from Squarespace

1. In Squarespace DNS for `cyclebyte.dev`, add **NS** records for host `conspectus` with each of the four name servers from `terraform output dns_zone_name_servers`.
2. Wait for propagation, then check from anywhere:
   ```bash
   dig +short NS conspectus.cyclebyte.dev      # the four Azure name servers
   dig +short conspectus.cyclebyte.dev         # the VM IP
   dig +short anything.conspectus.cyclebyte.dev
   ```

No per-event DNS records are ever needed.

## 5. Prepare the VM (Ansible)

See [infrastructure/ansible/README.md](infrastructure/ansible/README.md):

```bash
cd infrastructure/ansible
cp inventory.example.ini inventory.ini        # VM IP and your CIDR
docker run --rm -it -v "$PWD:/ansible" -w /ansible -v "$HOME/.ssh:/root/.ssh:ro" alpine/ansible:2.21.0 \
  sh -c 'ansible-galaxy collection install -r requirements.yml && ansible-playbook site.yml --check --diff'
# then the same without --check
```

It upgrades packages, enables unattended security upgrades, installs Docker from Docker's repository (log rotation, live restore), enables ufw (22 from your CIDR, 80/443/8883), hardens SSH (keys only, no root), creates `/opt/conspectus`, the ACME directory (owner 65534, 0700) and the backup directory (owner 999, 0700), and installs the daily backup timer.

## 6. First deployment

On the VM, as the admin user:

```bash
cd /opt/conspectus
git clone https://github.com/<owner>/conspectus.git . && git checkout <commit or tag>
cp .env.production.example .env.production && chmod 600 .env.production
$EDITOR .env.production          # every CHANGE-ME; CONSPECTUS_VERSION = the tag or short commit (docs/SECRETS.md)
docker compose -f compose.production.yaml --env-file .env.production build
docker compose -f compose.production.yaml --env-file .env.production up -d --wait
```

Smoke test:

```bash
curl -fsS https://conspectus.cyclebyte.dev/healthz
curl -fsS https://conspectus.cyclebyte.dev/api/status | head -c 300
openssl s_client -connect conspectus.cyclebyte.dev:8883 -servername demo-check.conspectus.cyclebyte.dev </dev/null 2>/dev/null | openssl x509 -noout -subject -issuer -dates
docker compose -f compose.production.yaml --env-file .env.production ps
```

Then, in a browser: sign in with an operator address from `PLATFORM_ADMIN_EMAILS` (checks SMTP), open the admin dashboard, create a short test event, ingest with the simulator from your laptop against the public URL, destroy it and check the deletion receipt verifies (`docs/deletion-receipts.md`).

Optional monitoring: add `--profile monitoring` to `up`, then `ssh -L 3030:127.0.0.1:3030 -L 9090:127.0.0.1:9090 conspectus@<ip>`. Prometheus can't scrape Traefik's metrics in production (its ping entrypoint binds to loopback inside the Traefik container); API and orchestrator metrics work.

## 7. Upgrades and rollback

Upgrade (prefer a time with no live events; the admin dashboard shows them):

```bash
cd /opt/conspectus
sh scripts/backup.sh                                     # fresh control-plane backup
git fetch && git checkout <new tag or commit>
sed -i 's/^CONSPECTUS_VERSION=.*/CONSPECTUS_VERSION=<new>/' .env.production
docker compose -f compose.production.yaml --env-file .env.production build
docker compose -f compose.production.yaml --env-file .env.production up -d --wait
```

`migrate` runs before the API and orchestrator start. Live event stacks keep running during the control-plane restart; their workers keep the image they were created with until the event ends. Device connections reconnect (MQTT and WebSocket clients and the SDKs retry; REST devices buffer).

Rollback:

- **No migration in the release:** check out the previous tag, set `CONSPECTUS_VERSION` back (the old images are still on the VM), `up -d --wait`.
- **The release added migrations:** migrations are forward-only. Either roll forward with a fix, or restore the backup taken before the upgrade (docs/BACKUPS.md — read its warning about live events) and start the previous version.

Image housekeeping (Conspectus images only): `docker image ls conspectus/*` and remove versions older than the previous one.

## 8. Troubleshooting

| Symptom | Check |
|---|---|
| Browser shows a "TRAEFIK DEFAULT CERT" | ACME failed: `docker compose … logs traefik | grep -i acme`. Usual causes: delegation not live yet (`dig NS`), the managed identity lacks DNS Zone Contributor on the zone, wrong `AZURE_SUBSCRIPTION_ID`/`AZURE_RESOURCE_GROUP`, Let's Encrypt rate limits after repeated failures (wait an hour). |
| Sign-in emails don't arrive | `docker compose … logs api | grep -i smtp`. Production requires TLS: port 587 with STARTTLS (`SMTP_SECURE=false`) or 465 (`SMTP_SECURE=true`); check sender verification at the provider. |
| `api` unhealthy at start | `logs migrate` (a failed migration stops startup), `logs api` (missing env: the config refuses the dev master key in production). |
| Event stuck in provisioning | Admin dashboard → Resources; `logs orchestrator`; disk space (`df -h`); provisioning is disk-bound (ADR 0033). |
| Ingestion returns 503 `infrastructure_protection` | Disk under 5% free or a large processing backlog (ADR 0031). Free disk; never delete event volumes by hand. |
| MQTTS clients can't connect | NSG and ufw allow 8883; the client uses SNI `<slug>.conspectus.cyclebyte.dev`; `logs traefik`. |
| Disk filling up | `docker system df`; old `conspectus/*` images; backups in `BACKUP_DIR`; event storage quotas (4 GiB per event). |

## 9. Launch checklist

Before opening to researchers:

- [ ] Terraform plan reviewed; resources created; NSG allows only 80/443/8883 and SSH from your CIDR.
- [ ] DNS delegated; `dig` returns the VM IP for the apex and a random subdomain.
- [ ] Ansible applied; `ssh` with a password is refused; `ufw status` matches; unattended upgrades on.
- [ ] `.env.production` complete, `chmod 600`; master key copied to a password manager or Key Vault (docs/SECRETS.md).
- [ ] Third-party images pinned by digest in `compose.production.yaml` (resolve the tags with `docker buildx imagetools inspect`) and `sh scripts/security-scan.sh` run on the VM's build with no HIGH/CRITICAL findings.
- [ ] Valid Let's Encrypt wildcard certificate on 443 and 8883.
- [ ] Sign-in email received; operator account reaches the admin dashboard.
- [ ] Test event end to end over the public URL (REST, WebSocket, MQTTS), destroyed, receipt verified.
- [ ] Backup timer active; first dump present; restore drill passed on the VM.
- [ ] Off-host backup copy decided (docs/BACKUPS.md).
- [ ] Monitoring decision: run the profile or not (about 300 MiB).
- [ ] Benchmarks re-run on the VM (`scripts/bench.sh`, a reduced set) and capacity defaults confirmed (ADR 0033 numbers are local).
- [ ] Privacy notice and terms reviewed by the owner (data retention: 72 h live limit, deletion receipts, control-plane backups for `BACKUP_KEEP_DAYS`).
- [ ] Optional: live LoRaWAN network server test, physical device tests.

## 10. External requirements (owner only)

Azure subscription and credentials, Squarespace DNS access, SMTP credentials, optional map-provider keys, LoRaWAN network server accounts and physical devices for real-world validation. None of these block development; each is listed where it's used.
