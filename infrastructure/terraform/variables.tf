variable "subscription_id" {
  description = "Azure subscription that holds the deployment."
  type        = string
}

variable "location" {
  description = "Azure region."
  type        = string
  default     = "westeurope"
}

variable "resource_group_name" {
  description = "Resource group for every Conspectus resource."
  type        = string
  default     = "conspectus-prod"
}

variable "name_prefix" {
  description = "Prefix for resource names."
  type        = string
  default     = "conspectus"
}

variable "vm_size" {
  description = "VM size. The capacity target is about 2 vCPU / 4 GB (ADR 0033)."
  type        = string
  default     = "Standard_B2s"
}

variable "os_disk_size_gb" {
  description = "OS disk size. Holds Docker images, the control DB, two events at their storage quota and backups."
  type        = number
  default     = 64
}

variable "admin_username" {
  description = "Login user on the VM (SSH key only; password login is disabled)."
  type        = string
  default     = "conspectus"
}

variable "ssh_public_key" {
  description = "OpenSSH public key for the admin user."
  type        = string
}

variable "ssh_allowed_cidrs" {
  description = "Source ranges allowed to reach SSH (the owner's address). Never 0.0.0.0/0."
  type        = list(string)
  validation {
    condition     = length(var.ssh_allowed_cidrs) > 0 && !contains(var.ssh_allowed_cidrs, "0.0.0.0/0") && !contains(var.ssh_allowed_cidrs, "*")
    error_message = "List at least one specific CIDR for SSH; 0.0.0.0/0 is not allowed."
  }
}

variable "dns_zone_name" {
  description = "Delegated DNS zone (NS records for it are added at Squarespace)."
  type        = string
  default     = "conspectus.cyclebyte.dev"
}

variable "tags" {
  description = "Tags on every resource."
  type        = map(string)
  default     = { app = "conspectus", managed-by = "terraform" }
}
