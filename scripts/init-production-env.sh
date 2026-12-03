#!/usr/bin/env sh
# Run ON THE SERVER once (S29b): creates .env.production from the template with freshly generated random secrets
# (master key, control DB password, Grafana password). Values are generated here and never printed.
#   sh scripts/init-production-env.sh [PUBLIC_BASE_URL] [ACME/operator email]
set -eu
cd "$(dirname "$0")/.."
f=.env.production
[ -e "$f" ] && { echo "$f already exists; not overwriting."; exit 1; }
umask 077
rnd() { head -c "$1" /dev/urandom | base64 | tr -d '\n=+/' ; }
cp .env.production.example "$f"
chmod 600 "$f"
set_kv() { k=$1; v=$2; if grep -q "^$k=" "$f"; then sed -i "s|^$k=.*|$k=$v|" "$f"; else printf '%s=%s\n' "$k" "$v" >> "$f"; fi; }
set_kv CONSPECTUS_MASTER_KEY "$(rnd 48)"
set_kv POSTGRES_PASSWORD "$(rnd 32)"
set_kv GRAFANA_ADMIN_PASSWORD "$(rnd 24)"
set_kv CONSPECTUS_VERSION "$(git rev-parse --short HEAD 2>/dev/null || cat VERSION 2>/dev/null || echo initial)"
[ -n "${1:-}" ] && set_kv PUBLIC_BASE_URL "$1"
if [ -n "${2:-}" ]; then set_kv ACME_EMAIL "$2"; set_kv PLATFORM_ADMIN_EMAILS "$2"; fi
echo "Created $f (mode 600) with generated secrets. Add provider secrets with: sh scripts/set-secret.sh NAME"
echo "Back up CONSPECTUS_MASTER_KEY to a password manager (docs/SECRETS.md)."
