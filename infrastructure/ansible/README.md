# Ansible: prepare an existing Ubuntu VM

`site.yml` prepares an existing Ubuntu 24.04 VM for Conspectus (S29, ADR 0037): package upgrades and unattended security upgrades, Docker Engine and the Compose plugin from Docker's repository (log rotation, live restore, `icc` off), ufw (SSH from your CIDRs, 80/443/8883), SSH hardening (keys only, no root, no forwarding), the directories `compose.production.yaml` expects (`/opt/conspectus`, ACME storage owned by 65534, backups owned by 999), and the daily control-plane backup timer.

It does **not** deploy the application (DEPLOYMENT.md §6) and is **never run without the owner's authorization**.

## Validate (offline)

```bash
sh scripts/infra-validate.sh      # includes ansible-playbook --syntax-check
```

## Run (owner)

```bash
cd infrastructure/ansible
cp inventory.example.ini inventory.ini            # git-ignored: VM address, your CIDR
docker run --rm -it -v "$PWD:/ansible" -w /ansible -v "$HOME/.ssh:/root/.ssh:ro" alpine/ansible:2.21.0 \
  sh -c 'ansible-galaxy collection install -r requirements.yml && ansible-playbook site.yml --check --diff'
# review, then run again without --check
```

Notes:

- On a fresh VM, `--check` stops at the Docker package step: in check mode the Docker repository isn't really added, so its packages aren't found yet. Everything up to that point is a real dry run.
- Keep an SSH session open while it runs: the sshd change is validated (`sshd -t`) before it's installed, but a wrong CIDR in `ssh_allowed_cidrs` would lock you out (recover with the DigitalOcean Recovery Console).
- Docker publishes ports through its own iptables chains, which bypass ufw. The DigitalOcean Cloud Firewall, if configured, filters before the host; only Traefik publishes ports (enforced by `scripts/check-production-compose.ts`).
- Docker's install script is not used; packages come from Docker's signed apt repository.

## Firewall defaults (#77, ADR 0046)

- The play refuses to run when `ssh_allowed_cidrs` allows everyone (`"any"` or a `/0`) unless `ssh_open_to_internet=true`.
- ufw denies outgoing traffic by default and allows only `egress_tcp_ports` / `egress_udp_ports`, mirroring the
  Terraform Cloud Firewall egress. Run with `--check --diff` first.
