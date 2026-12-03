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
  description = "Sources allowed to reach SSH. Keys only and rate-limited on the host; narrow to your address if it is static."
  type        = list(string)
  default     = ["0.0.0.0/0", "::/0"]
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
