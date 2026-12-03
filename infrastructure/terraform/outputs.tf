output "ipv4_address" {
  description = "Droplet address (apex and wildcard A records point here)."
  value       = digitalocean_droplet.main.ipv4_address
}

output "squarespace_ns_records" {
  description = "Add these as NS records for host \"conspectus\" in Squarespace DNS (delegation of the subdomain only)."
  value       = ["ns1.digitalocean.com", "ns2.digitalocean.com", "ns3.digitalocean.com"]
}

output "ssh" {
  description = "First login (root; Ansible then creates the deploy user and disables root login)."
  value       = "ssh root@${digitalocean_droplet.main.ipv4_address}"
}
