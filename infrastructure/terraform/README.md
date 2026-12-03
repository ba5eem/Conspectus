# Terraform: Azure infrastructure (plan-only)

Defines the single-VM Azure deployment (S29, ADR 0037): resource group, VNet/subnet, NSG, static public IP, NIC, Ubuntu 24.04 VM (`Standard_B2s`) with a system-assigned managed identity, the `conspectus.cyclebyte.dev` DNS zone with `@` and `*` A records, and a **DNS Zone Contributor** role assignment on that zone only (for Traefik's DNS-01 challenge).

**Never applied by automation** (SPEC §0.7, §0.11). Only the owner runs `plan`/`apply`, with their own Azure login.

## Validate (offline, no Azure access needed)

```bash
sh scripts/infra-validate.sh          # terraform fmt -check, init -backend=false, validate (+ Ansible, compose)
```

## Plan (owner)

```bash
az login                                       # on your machine; creates ~/.azure
cd infrastructure/terraform
cp terraform.tfvars.example terraform.tfvars   # git-ignored
docker run --rm -it -v "$PWD:/tf" -w /tf -v "$HOME/.azure:/root/.azure" hashicorp/terraform:1.17.3 init
docker run --rm -it -v "$PWD:/tf" -w /tf -v "$HOME/.azure:/root/.azure" hashicorp/terraform:1.17.3 plan -out tfplan
```

The `hashicorp/terraform` image doesn't include the Azure CLI. If the provider can't use the mounted `~/.azure` token cache, authenticate with a service principal through environment variables instead (`ARM_CLIENT_ID`, `ARM_CLIENT_SECRET`, `ARM_TENANT_ID`, `-e` flags on `docker run`), never in files in this folder.

## State

State is local (`terraform.tfstate`, git-ignored) and contains resource IDs and the public IP, not secrets. For durability, use an `azurerm` backend in a storage account you create by hand:

```hcl
terraform {
  backend "azurerm" {
    resource_group_name  = "conspectus-tfstate"
    storage_account_name = "<unique name>"
    container_name       = "tfstate"
    key                  = "conspectus.tfstate"
  }
}
```

## Variables

| Variable | Default | Notes |
|---|---|---|
| `subscription_id` | — | Required |
| `ssh_public_key` | — | Required |
| `ssh_allowed_cidrs` | — | Required; `0.0.0.0/0` is rejected by validation |
| `location` | `westeurope` | |
| `vm_size` | `Standard_B2s` | 2 vCPU / 4 GiB target (ADR 0033) |
| `os_disk_size_gb` | `64` | Two events at the 4 GiB quota, images, backups, headroom |
| `dns_zone_name` | `conspectus.cyclebyte.dev` | |

Not included (owner decisions): Azure Backup / snapshots, a storage account for off-host backups, Key Vault, alerting.
