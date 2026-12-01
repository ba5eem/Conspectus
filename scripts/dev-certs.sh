#!/usr/bin/env sh
# Generates a self-signed development certificate for the MQTT TLS listener (port 8883).
# Output: infrastructure/dev-certs/mqtt.{crt,key} (git-ignored). Uses openssl inside a container.
set -eu
cd "$(dirname "$0")/.."
mkdir -p infrastructure/dev-certs
docker run --rm -v "$PWD/infrastructure/dev-certs:/out" alpine:3.21 sh -c '
  apk add --no-cache openssl >/dev/null &&
  openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=conspectus-dev" \
    -addext "subjectAltName=DNS:localhost,DNS:api,DNS:conspectus.localhost,IP:127.0.0.1" \
    -keyout /out/mqtt.key -out /out/mqtt.crt 2>/dev/null &&
  chmod 644 /out/mqtt.key /out/mqtt.crt'
echo "dev certificate written to infrastructure/dev-certs/ (development only; never use in production)"
