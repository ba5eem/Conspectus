# Conspectus on Azure (S29, ADR 0037). PLAN-ONLY: never applied by automation (SPEC §0.7, §0.11).
# The owner runs `terraform plan` (and, if they choose, `apply`) with their own Azure credentials. See README.md.
terraform {
  required_version = ">= 1.9"
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.64"
    }
  }
  # State is local by default. For a shared or long-lived setup, configure an azurerm backend (README.md).
}

provider "azurerm" {
  features {}
  subscription_id = var.subscription_id
}
