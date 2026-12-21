# Optional: create the A record in DigitalOcean DNS. With manage_dns = false, point the domain at the
# droplet's ipv4_address at whichever DNS provider owns the zone.
data "digitalocean_domain" "zone" {
  count = var.manage_dns ? 1 : 0
  name  = var.dns_zone
}

resource "digitalocean_record" "a" {
  count  = var.manage_dns ? 1 : 0
  domain = data.digitalocean_domain.zone[0].name
  type   = "A"
  name   = var.dns_name
  value  = digitalocean_droplet.bridge.ipv4_address
  ttl    = 300
}
