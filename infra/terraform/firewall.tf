# Only the reverse proxy is public. The bridge itself binds 127.0.0.1 (AVIARY_HOST in the unit);
# agents dial out to /api/runtimes/channel, so no other port is open.
resource "digitalocean_firewall" "bridge" {
  name        = "${var.name}-fw"
  droplet_ids = [digitalocean_droplet.bridge.id]

  inbound_rule {
    protocol         = "tcp"
    port_range       = "22"
    source_addresses = var.ssh_cidrs
  }

  inbound_rule {
    protocol         = "tcp"
    port_range       = "80"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  inbound_rule {
    protocol         = "tcp"
    port_range       = "443"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  # Caddy serves HTTP/3 on UDP 443; without this rule browsers fall back to TCP, which is much
  # slower on lossy long-haul paths.
  inbound_rule {
    protocol         = "udp"
    port_range       = "443"
    source_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "tcp"
    port_range            = "all"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "udp"
    port_range            = "all"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }

  outbound_rule {
    protocol              = "icmp"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}
