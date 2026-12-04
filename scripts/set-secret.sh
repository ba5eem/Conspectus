#!/usr/bin/env sh
# Run ON THE SERVER (S29b): sets one secret in .env.production from a hidden prompt, so it never appears on screen,
# in shell history or in process listings.
#   ssh -t <user>@<server> 'cd /opt/conspectus && sh scripts/set-secret.sh DO_AUTH_TOKEN'
# Allowed names: DO_AUTH_TOKEN SMTP_USER SMTP_PASSWORD CONSPECTUS_MASTER_KEY POSTGRES_PASSWORD GRAFANA_ADMIN_PASSWORD APP_REVIEW_CODE
set -eu
cd "$(dirname "$0")/.."
f=.env.production
name=${1:?usage: set-secret.sh NAME}
case "$name" in
  DO_AUTH_TOKEN|SMTP_USER|SMTP_PASSWORD|CONSPECTUS_MASTER_KEY|POSTGRES_PASSWORD|GRAFANA_ADMIN_PASSWORD|APP_REVIEW_CODE) ;;
  *) echo "unknown secret name: $name"; exit 2 ;;
esac
[ -f "$f" ] || { echo "$f is missing: run scripts/init-production-env.sh first"; exit 1; }
[ -t 0 ] || { echo "run with ssh -t (needs a terminal for the hidden prompt)"; exit 1; }
trap 'stty echo 2>/dev/null' EXIT INT TERM
printf '%s: ' "$name"; stty -echo; IFS= read -r value; stty echo; printf '\n'
[ -n "$value" ] || { echo "empty value; nothing changed"; exit 1; }
case "$value" in *'|'*|*"
"*) echo "value contains unsupported characters ('|' or newline)"; exit 1 ;; esac
umask 077
tmp=$(mktemp "$f.XXXXXX")
grep -v "^$name=" "$f" > "$tmp" || true
printf '%s=%s\n' "$name" "$value" >> "$tmp"
chmod 600 "$tmp" && mv "$tmp" "$f"
unset value
echo "$name saved in $f. Apply with: docker compose -f compose.production.yaml --env-file .env.production up -d"
