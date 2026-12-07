resource "digitalocean_droplet" "main" {
  name       = var.name
  region     = var.region
  size       = var.size
  image      = var.image
  ssh_keys   = var.ssh_key_fingerprints
  monitoring = true
  ipv6       = false
  tags       = var.tags

  lifecycle {
    # Image changes would rebuild the server; OS updates come from unattended-upgrades instead.
    ignore_changes = [image]
  }
}

# Only Traefik's ports are public: HTTP (redirect), HTTPS and MQTT over TLS. ufw on the host mirrors this.
resource "digitalocean_firewall" "main" {
  name        = "${var.name}-fw"
  droplet_ids = [digitalocean_droplet.main.id]
  tags        = var.tags

  # Management ingress: only the listed sources (#77).
  inbound_rule {
    protocol         = "tcp"
    port_range       = "22"
    source_addresses = var.ssh_allowed_cidrs
  }

  dynamic "inbound_rule" {
    for_each = ["80", "443", "8883"]
    content {
      protocol         = "tcp"
      port_range       = inbound_rule.value
      source_addresses = ["0.0.0.0/0", "::/0"]
    }
  }

  # Egress is limited to the services the platform uses (#77); everything else is dropped.
  dynamic "outbound_rule" {
    for_each = var.egress_tcp_ports
    content {
      protocol              = "tcp"
      port_range            = outbound_rule.value
      destination_addresses = ["0.0.0.0/0", "::/0"]
    }
  }

  dynamic "outbound_rule" {
    for_each = var.egress_udp_ports
    content {
      protocol              = "udp"
      port_range            = outbound_rule.value
      destination_addresses = ["0.0.0.0/0", "::/0"]
    }
  }

  outbound_rule {
    protocol              = "icmp"
    destination_addresses = ["0.0.0.0/0", "::/0"]
  }
}

resource "digitalocean_domain" "main" {
  name = var.domain
}

resource "digitalocean_record" "apex" {
  domain = digitalocean_domain.main.id
  type   = "A"
  name   = "@"
  value  = digitalocean_droplet.main.ipv4_address
  ttl    = 300
}

# One wildcard covers every event host (<slug>.conspectus.cyclebyte.dev); nothing per event.
resource "digitalocean_record" "wildcard" {
  domain = digitalocean_domain.main.id
  type   = "A"
  name   = "*"
  value  = digitalocean_droplet.main.ipv4_address
  ttl    = 300
}

# Mail (Resend) DKIM/SPF/DMARC records are managed in the console: their values come from the provider and change
# if the sending domain is re-verified.
