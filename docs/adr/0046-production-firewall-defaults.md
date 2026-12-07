# ADR 0046: Production firewall defaults

- Status: accepted
- Date: 2026-12-07
- Issue: #77 (CX-22)

## Context

The Terraform Cloud Firewall allowed SSH from `0.0.0.0/0` and `::/0` by default, and all outbound TCP and UDP. The
Ansible example inventory used `ssh_allowed_cidrs=["any"]`, and ufw allowed all outgoing traffic. Nothing checked
these defaults, so a change could widen access without anyone noticing.

## Decision

- Management ingress: `ssh_allowed_cidrs` is required, with no default. A `/0` source needs the explicit
  `ssh_open_to_internet = true` opt-in (Terraform validation, and an Ansible assert). The examples use a
  documentation address.
- Public ingress stays exactly 80, 443 and 8883.
- Service egress is limited to single listed ports: TCP 53, 80, 443, 465, 587 and UDP 53, 123, plus ICMP. Terraform
  (`egress_tcp_ports`, `egress_udp_ports`) and Ansible (ufw default deny outgoing) use the same lists.
- `scripts/check-firewall-policy.ts` runs in `scripts/infra-validate.sh` (CI) and fails on any regression:
  an SSH default, a missing opt-in, port ranges, extra inbound rules, or permissive ufw policies. A unit test
  mutates the sources to show that each check fires.

## Consequences

The owner must set `ssh_allowed_cidrs` before the next plan. A new outbound dependency on another port has to
be added to both lists. Nothing was planned or applied; the live Droplet changes only when the owner applies.
