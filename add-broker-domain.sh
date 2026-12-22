#!/usr/bin/env bash
# Put a white-label broker's domain live on this server — nginx vhost + TLS.
# Run ON THE HOST (not in a container), from the repo checkout:
#
#   sudo ./add-broker-domain.sh broker.example.com you@yourmail.com
#
# Before running:
#   1. The broker exists (Admin → Brokers) with this exact domain listed.
#   2. The domain's DNS A record points at this server (TTL 300 first — see
#      DEPLOY.md), and resolves: `dig +short broker.example.com`.
# After: Admin → Brokers → Domain shows DNS and HTTPS green.
#
# Safe to re-run: the vhost is rewritten, certbot keeps an existing cert.
set -euo pipefail

DOMAIN="${1:-}"
EMAIL="${2:-}"
if [[ -z "$DOMAIN" || -z "$EMAIL" ]]; then
  echo "usage: sudo $0 <domain> <email-for-letsencrypt>" >&2
  exit 1
fi
DOMAIN="$(echo "$DOMAIN" | tr '[:upper:]' '[:lower:]')"
# A bare hostname only — it is written into an nginx config.
if [[ ! "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]]; then
  echo "not a domain name: $DOMAIN" >&2
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "run with sudo" >&2
  exit 1
fi

HERE="$(cd "$(dirname "$0")" && pwd)"
TEMPLATE="$HERE/nginx/broker-domain.conf.template"
CONF="/etc/nginx/conf.d/broker-${DOMAIN}.conf"

echo "→ DNS: $(getent hosts "$DOMAIN" | awk '{print $1}' | tr '\n' ' ')"
sed "s/__DOMAIN__/${DOMAIN}/g" "$TEMPLATE" > "$CONF"
echo "→ wrote $CONF"

if ! nginx -t; then
  echo "nginx config test failed — removing $CONF" >&2
  rm -f "$CONF"
  exit 1
fi
systemctl reload nginx
echo "→ nginx reloaded"

certbot --nginx -d "$DOMAIN" --redirect --agree-tos -m "$EMAIL" --no-eff-email --non-interactive
echo "→ https://$DOMAIN is live. Check: curl -s https://$DOMAIN/api/tenant/config"
