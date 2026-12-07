variable "name" {
  description = "Droplet and firewall name."
  type        = string
  default     = "conspectus-vm"
}

variable "region" {
  description = "DigitalOcean region (the live Droplet is in sfo2)."
  type        = string
  default     = "sfo2"
}

variable "size" {
  description = "Droplet size. Premium Intel, 1 vCPU / 2 GiB / 70 GB: one research event plus the demo (ADR 0038). A CPU/RAM-only resize to a larger size is reversible; a disk resize is not."
  type        = string
  default     = "s-1vcpu-2gb-intel"
}

variable "image" {
  description = "Base image."
  type        = string
  default     = "ubuntu-24-04-x64"
}

variable "ssh_key_fingerprints" {
  description = "Fingerprints of SSH keys already added to the DigitalOcean account (the deploy key)."
  type        = list(string)
}

variable "ssh_allowed_cidrs" {
  description = "Management sources allowed to reach SSH (#77): your static address or VPN egress, e.g. [\"203.0.113.10/32\"]. Required; there is no default. Opening SSH to the whole internet also needs ssh_open_to_internet = true."
  type        = list(string)
  validation {
    condition     = length(var.ssh_allowed_cidrs) > 0 && alltrue([for c in var.ssh_allowed_cidrs : can(cidrhost(c, 0))])
    error_message = "ssh_allowed_cidrs must list at least one valid CIDR."
  }
  validation {
    condition     = var.ssh_open_to_internet || !anytrue([for c in var.ssh_allowed_cidrs : endswith(c, "/0")])
    error_message = "SSH open to the internet (a /0 source) needs ssh_open_to_internet = true. Prefer specific management addresses."
  }
}

variable "ssh_open_to_internet" {
  description = "Explicit opt-in to allow SSH from any address (keys only and rate-limited on the host). Off by default."
  type        = bool
  default     = false
}

variable "egress_tcp_ports" {
  description = "Outbound TCP ports the host and its containers need (#77): DNS, HTTP/HTTPS (packages, images, ACME, tiles, backups) and SMTP submission. Add a port only for a service that needs it."
  type        = list(string)
  default     = ["53", "80", "443", "465", "587"]
  validation {
    condition     = alltrue([for p in var.egress_tcp_ports : can(regex("^[0-9]{1,5}$", p))])
    error_message = "List single ports, not ranges."
  }
}

variable "egress_udp_ports" {
  description = "Outbound UDP ports: DNS and NTP."
  type        = list(string)
  default     = ["53", "123"]
  validation {
    condition     = alltrue([for p in var.egress_udp_ports : can(regex("^[0-9]{1,5}$", p))])
    error_message = "List single ports, not ranges."
  }
}

variable "domain" {
  description = "DNS zone delegated from Squarespace with NS records (SPEC §0.14)."
  type        = string
  default     = "conspectus.cyclebyte.dev"
}

variable "tags" {
  description = "Tags on the Droplet and firewall."
  type        = list(string)
  default     = ["conspectus"]
}
