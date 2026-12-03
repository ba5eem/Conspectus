# Conspectus on DigitalOcean (S29b, ADR 0038). PLAN-ONLY for automation: the owner runs plan/apply with their own
# DigitalOcean token (SPEC §0.7, §0.14). The live Droplet was created in the console; see README.md to import it.
terraform {
  required_version = ">= 1.9"
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.109"
    }
  }
}

# Reads DIGITALOCEAN_TOKEN from the environment. Never put a token in these files.
provider "digitalocean" {}
