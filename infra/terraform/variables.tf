variable "name" {
  description = "Droplet and resource name prefix."
  type        = string
  default     = "aviary-bridge"
}

variable "region" {
  description = "DigitalOcean region slug (sgp1 is closest to the Hong Kong relay)."
  type        = string
  default     = "sgp1"
}

variable "size" {
  description = "Droplet size. 2 GB is enough for Node + SQLite + a native better-sqlite3 build."
  type        = string
  default     = "s-1vcpu-2gb"
}

variable "image_slug" {
  description = "Ubuntu image slug."
  type        = string
  default     = "ubuntu-24-04-x64"
}

variable "domain" {
  description = "Public hostname without a scheme or path (e.g. aviary.example.com). Caddy and AVIARY_PUBLIC_URL use it."
  type        = string
  validation {
    condition     = length(var.domain) > 3 && can(regex("^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$", var.domain))
    error_message = "domain must be a bare hostname, with no scheme or path."
  }
}

variable "admin_ssh_key_name" {
  description = "Name of an existing DigitalOcean SSH key to install on the droplet (the key is already on the account)."
  type        = string
  validation {
    condition     = length(trimspace(var.admin_ssh_key_name)) > 0
    error_message = "admin_ssh_key_name is required."
  }
}

variable "deploy_ssh_public_key" {
  description = "Public key for the unprivileged deploy user used by GitHub Actions."
  type        = string
  validation {
    condition     = length(trimspace(var.deploy_ssh_public_key)) > 0
    error_message = "deploy_ssh_public_key is required."
  }
}

variable "ssh_cidrs" {
  description = "Who may reach TCP/22. GitHub-hosted runners have dynamic IPs; key-only auth + fail2ban is the default posture."
  type        = list(string)
  default     = ["0.0.0.0/0", "::/0"]
}

variable "volume_size_gb" {
  description = "Data volume: SQLite auth/control-plane, runtime token hashes, avatars, preferences."
  type        = number
  default     = 10
  validation {
    condition     = var.volume_size_gb >= 10
    error_message = "DigitalOcean volumes start at 10 GB."
  }
}

variable "enable_backups" {
  description = "Weekly DigitalOcean droplet backups (20% of the droplet price)."
  type        = bool
  default     = true
}

variable "manage_dns" {
  description = "Create the A record in DigitalOcean DNS. Set false if the zone lives elsewhere."
  type        = bool
  default     = false
}

variable "dns_zone" {
  description = "The DigitalOcean DNS zone (e.g. example.com) when manage_dns is true."
  type        = string
  default     = ""
  validation {
    condition     = !var.manage_dns || length(trimspace(var.dns_zone)) > 0
    error_message = "dns_zone is required when manage_dns is true."
  }
}

variable "dns_name" {
  description = "The record name inside the zone (e.g. aviary, or @ for the apex) when manage_dns is true."
  type        = string
  default     = ""
  validation {
    condition     = !var.manage_dns || length(trimspace(var.dns_name)) > 0
    error_message = "dns_name is required when manage_dns is true."
  }
}

variable "admin_email" {
  description = "Optional bootstrap admin email, written to AVIARY_BOOTSTRAP_ADMIN_EMAIL."
  type        = string
  default     = ""
}

variable "tags" {
  description = "DigitalOcean tags applied to the droplet and volume."
  type        = list(string)
  default     = ["aviary"]
}
