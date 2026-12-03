output "public_ip" {
  description = "VM public IP (A records @ and * point here)."
  value       = azurerm_public_ip.main.ip_address
}

output "dns_zone_name_servers" {
  description = "Add these as NS records for the zone at Squarespace (delegation)."
  value       = azurerm_dns_zone.main.name_servers
}

output "ssh" {
  description = "SSH command for the admin user."
  value       = "ssh ${var.admin_username}@${azurerm_public_ip.main.ip_address}"
}

output "traefik_env" {
  description = "Values for .env.production (managed identity DNS-01)."
  value = {
    AZURE_AUTH_METHOD     = "msi"
    AZURE_SUBSCRIPTION_ID = var.subscription_id
    AZURE_RESOURCE_GROUP  = azurerm_resource_group.main.name
    AZURE_ZONE_NAME       = azurerm_dns_zone.main.name
  }
}
