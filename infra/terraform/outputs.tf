output "ipv4_address" {
  description = "Point DNS here if manage_dns is false."
  value       = digitalocean_droplet.bridge.ipv4_address
}

output "url" {
  description = "The public origin; set AVIARY_PUBLIC_URL to this (the unit template does)."
  value       = "https://${var.domain}"
}

output "ssh_admin" {
  description = "Root SSH (key-only); use the DO console if SSH is locked down."
  value       = "ssh root@${digitalocean_droplet.bridge.ipv4_address}"
}

output "ssh_deploy" {
  description = "The unprivileged deploy user used by GitHub Actions."
  value       = "ssh deploy@${digitalocean_droplet.bridge.ipv4_address}"
}

output "data_volume" {
  description = "Persistent data (auth DB, control plane, token hashes, avatars, preferences)."
  value       = digitalocean_volume.data.name
}

output "dns" {
  description = "The DNS record that must exist before Caddy can obtain a certificate."
  value       = var.manage_dns ? "A ${var.domain} -> ${digitalocean_droplet.bridge.ipv4_address} (DigitalOcean DNS)" : "Create an A record: ${var.domain} -> ${digitalocean_droplet.bridge.ipv4_address}"
}

output "next_steps" {
  value = <<-EOT
    1. Ensure ${var.domain} resolves to ${digitalocean_droplet.bridge.ipv4_address}.
    2. Set the GitHub repository variables/secrets (infra/terraform/README.md).
    3. Run the `deploy` workflow (workflow_dispatch) — it does not run automatically.
    4. Write the roster and mint one runtime token per agent on the droplet:
         sudo /usr/local/sbin/aviary-set-fleet < fleet.json
         sudo /usr/local/sbin/aviary-token fennel
    5. Point each plugin's `bridge` at https://${var.domain} (WSS) and restart it.
  EOT
}
