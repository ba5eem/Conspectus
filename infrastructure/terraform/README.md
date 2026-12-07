# Terraform: DigitalOcean infrastructure (plan-only for automation)

Describes the production infrastructure (S29b, ADR 0038): one Premium Intel Droplet (`s-1vcpu-2gb-intel`, Ubuntu 24.04, `sfo2`), a Cloud Firewall (22, 80, 443, 8883 in; all out), and the `conspectus.cyclebyte.dev` DNS domain with apex and wildcard A records. The subdomain is delegated from Squarespace with three NS records; the rest of `cyclebyte.dev` stays at Squarespace.

Automation never runs `plan` or `apply` (SPEC §0.7, §0.14). The owner does, with a DigitalOcean token in `DIGITALOCEAN_TOKEN` (a separate, broader token than the DNS-only one on the server).

## Validate (offline)

```bash
sh scripts/infra-validate.sh
```

## The live Droplet was created in the console: import it first

So that Terraform manages the existing resources instead of creating duplicates:

```bash
cd infrastructure/terraform
cp terraform.tfvars.example terraform.tfvars          # deploy key fingerprint (DigitalOcean → Settings → Security)
export DIGITALOCEAN_TOKEN=...                          # in your shell only
TF="docker run --rm -it -e DIGITALOCEAN_TOKEN -v $PWD:/tf -w /tf hashicorp/terraform:1.17.3"
$TF init
$TF import digitalocean_droplet.main <droplet id>     # from the console URL or `doctl compute droplet list`
$TF import digitalocean_domain.main conspectus.cyclebyte.dev
$TF import digitalocean_record.apex conspectus.cyclebyte.dev,<record id>       # `doctl compute domain records list conspectus.cyclebyte.dev`
$TF import digitalocean_record.wildcard conspectus.cyclebyte.dev,<record id>
$TF plan                                               # expect only the firewall to be created if you haven't made one
```

For a fresh rebuild elsewhere, skip the imports and run `plan` then `apply`.

## Resizing

Change `size` and `apply` (or resize in the console). Resizing powers the Droplet off for about a minute: do it outside an event's live window. Choose **CPU and RAM only**; a disk resize is permanent and prevents going back to a smaller size.

## State

Local (`terraform.tfstate`, git-ignored). It contains IDs and the public IP, not secrets.

Not managed here: the Resend mail records (values come from the provider), backups/snapshots, budget alerts.

## Firewall defaults (#77, ADR 0046)

- `ssh_allowed_cidrs` is required and has no default: list your management addresses (static IP or VPN egress).
  A `/0` source is refused unless you also set `ssh_open_to_internet = true`.
- Egress allows only `egress_tcp_ports` (DNS, 80, 443, SMTP 465/587) and `egress_udp_ports` (DNS, NTP), plus ICMP.
  If your mail provider uses another port, add it there and to the Ansible `egress_tcp_ports`.
- Before the next plan against the live Droplet, add `ssh_allowed_cidrs` to `terraform.tfvars`. The plan will
  then show the firewall rules narrowing. Review it before applying.
- `scripts/infra-validate.sh` checks these invariants (`scripts/check-firewall-policy.ts`).
