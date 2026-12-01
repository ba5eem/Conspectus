#!/usr/bin/env sh
# Development TLS (ADR 0011): a local CA plus a wildcard server certificate for
#   conspectus.localhost, *.conspectus.localhost, localhost, traefik, api, 127.0.0.1
# used by Traefik for https:// (:8443) and mqtts:// (:8883).
# Output: infrastructure/dev-certs/{ca.crt,ca.key,server.crt,server.key} (git-ignored).
# Optional: trust ca.crt in your OS/browser to avoid certificate warnings. Never use in production.
# Re-running keeps an existing CA (so a trusted CA stays trusted) and re-issues the server cert.
set -eu
cd "$(dirname "$0")/.."
mkdir -p infrastructure/dev-certs
docker run --rm -v "$PWD/infrastructure/dev-certs:/out" alpine:3.21 sh -ec '
  apk add --no-cache openssl >/dev/null
  cd /out
  if [ ! -f ca.key ] || [ ! -f ca.crt ]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=Conspectus Dev CA" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
      -keyout ca.key -out ca.crt 2>/dev/null
  fi
  cat > server.ext <<EOF
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:conspectus.localhost,DNS:*.conspectus.localhost,DNS:localhost,DNS:traefik,DNS:api,IP:127.0.0.1
EOF
  openssl req -newkey rsa:2048 -nodes -subj "/CN=conspectus.localhost" -keyout server.key -out server.csr 2>/dev/null
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 397 -extfile server.ext -out server.crt 2>/dev/null
  rm -f server.csr server.ext ca.srl mqtt.crt mqtt.key
  chmod 644 ca.crt server.crt server.key
  chmod 600 ca.key
'
echo "dev certificates written to infrastructure/dev-certs/ (trust ca.crt locally if you like; development only)"
