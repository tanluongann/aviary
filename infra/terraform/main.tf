locals {
  volume_name = "${var.name}-data"
  # DigitalOcean's volume by-id path on Ubuntu.
  data_device      = "/dev/disk/by-id/scsi-0DO_Volume_${local.volume_name}"
  admin_email_line = var.admin_email != "" ? "AVIARY_BOOTSTRAP_ADMIN_EMAIL=${var.admin_email}" : ""
}

data "digitalocean_ssh_key" "admin" {
  name = var.admin_ssh_key_name
}

resource "digitalocean_volume" "data" {
  region                   = var.region
  name                     = local.volume_name
  size                     = var.volume_size_gb
  initial_filesystem_type  = "ext4"
  initial_filesystem_label = "aviary-data"
  tags                     = var.tags
}

resource "digitalocean_droplet" "bridge" {
  name       = var.name
  image      = var.image_slug
  region     = var.region
  size       = var.size
  ssh_keys   = [data.digitalocean_ssh_key.admin.fingerprint]
  backups    = var.enable_backups
  monitoring = true
  ipv6       = false
  tags       = var.tags

  lifecycle {
    # Cloud-init is bootstrap; keep manual/one-off fixes on the live host from forcing a recreate.
    ignore_changes = [user_data]
  }

  user_data = templatefile("${path.module}/cloud-init.yaml.tftpl", {
    domain                = var.domain
    origin_domain         = local.origin_domain
    deploy_ssh_public_key = var.deploy_ssh_public_key
    volume_name           = local.volume_name
    data_device           = local.data_device
    admin_email_line      = local.admin_email_line
  })
}

resource "digitalocean_volume_attachment" "data" {
  droplet_id = digitalocean_droplet.bridge.id
  volume_id  = digitalocean_volume.data.id
}
