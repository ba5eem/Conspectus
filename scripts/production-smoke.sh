#!/usr/bin/env sh
# Local boot of compose.production.yaml (S29, ADR 0037). Builds the production images, starts the stack in a
# separate Compose project with throwaway test values, checks what can be checked without Azure, DNS or SMTP,
# runs the backup job and the restore drill, then removes everything it created.
#   sh scripts/production-smoke.sh
# Needs the development stack stopped (`docker compose down`): the control network name and ports 80/443/8883
# are shared. Let's Encrypt can't succeed locally, so a throwaway self-signed certificate stands in (tests/compose.production-smoke.yaml).
set -eu
cd "$(dirname "$0")/.."
P=conspectus-smoke
WORK="$PWD/artifacts/production-smoke"
ENV="$WORK/env"
if docker network inspect conspectus_control > /dev/null 2>&1; then
  echo "The conspectus_control network exists: stop the development stack first (docker compose down)."; exit 2
fi
rm -rf "$WORK"; mkdir -p "$WORK/letsencrypt" "$WORK/backups" "$WORK/certs"
chmod 777 "$WORK/letsencrypt" "$WORK/backups"   # local bind mounts only; Ansible sets real owners on the VM
# Throwaway self-signed certificate for the production names (stands in for the Let's Encrypt wildcard).
docker run --rm -v "$WORK/certs:/c" alpine:3.21 sh -c 'apk add -q --no-cache openssl && openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj "/CN=conspectus.cyclebyte.dev" -addext "subjectAltName=DNS:conspectus.cyclebyte.dev,DNS:*.conspectus.cyclebyte.dev" \
  -keyout /c/smoke.key -out /c/smoke.crt 2>/dev/null && chmod 644 /c/smoke.key'
printf 'tls:\n  certificates:\n    - certFile: /smoke-certs/smoke.crt\n      keyFile: /smoke-certs/smoke.key\n' > "$WORK/tls.yml"
# Throwaway values for a local boot. Not secrets; never used anywhere else.
cat > "$ENV" <<EOF
CONSPECTUS_VERSION=smoke
PUBLIC_BASE_URL=https://conspectus.cyclebyte.dev
CONSPECTUS_MASTER_KEY=smoke-test-only-$(date +%s)-not-a-production-key
POSTGRES_PASSWORD=smoke-test-only
PLATFORM_ADMIN_EMAILS=operator@example.test
SMTP_HOST=smtp.invalid
MAIL_FROM=Conspectus <no-reply@example.test>
ACME_EMAIL=operator@example.test
AZURE_SUBSCRIPTION_ID=00000000-0000-0000-0000-000000000000
AZURE_RESOURCE_GROUP=smoke
GRAFANA_ADMIN_PASSWORD=smoke-test-only
LETSENCRYPT_DIR=$WORK/letsencrypt
BACKUP_DIR=$WORK/backups
EOF
dc() { SMOKE_DIR="$WORK" docker compose -p "$P" -f compose.production.yaml -f tests/compose.production-smoke.yaml --env-file "$ENV" "$@"; }
cleanup() {
  dc --profile backup down -v --remove-orphans > /dev/null 2>&1 || true
  docker image rm conspectus/app:smoke conspectus/postgis:smoke > /dev/null 2>&1 || true
}
trap cleanup EXIT
fail=0
check() { if eval "$2" > /dev/null 2>&1; then echo "  ok    $1"; else echo "  FAIL  $1"; fail=1; fi; }

echo "== build"
dc build -q
echo "== up"
dc up -d --wait --wait-timeout 180
dc ps --format '{{.Service}}: {{.Status}}'

echo "== checks"
R="--resolve conspectus.cyclebyte.dev:443:127.0.0.1 --resolve conspectus.cyclebyte.dev:80:127.0.0.1 --resolve abc.conspectus.cyclebyte.dev:443:127.0.0.1"
# shellcheck disable=SC2086
{
check "HTTP redirects to HTTPS" "curl -s -o /dev/null -w '%{http_code} %{redirect_url}' $R http://conspectus.cyclebyte.dev/ | grep -q '^30[18] https://conspectus.cyclebyte.dev/'"
check "health through Traefik over TLS" "curl -fsk $R https://conspectus.cyclebyte.dev/healthz"
check "HSTS, nosniff and frame headers" "curl -sk -D - -o /dev/null $R https://conspectus.cyclebyte.dev/ | tr -d '\r' | grep -qi '^strict-transport-security: max-age=31536000; includeSubDomains' && curl -sk -D - -o /dev/null $R https://conspectus.cyclebyte.dev/ | grep -qi '^x-content-type-options: nosniff'"
check "web app served" "curl -fsk $R https://conspectus.cyclebyte.dev/ | grep -qi '<html'"
check "public status API" "curl -fsk $R https://conspectus.cyclebyte.dev/api/status | grep -q components"
check "event host serves ingestion only (control plane 404)" "test \"\$(curl -sk -o /dev/null -w '%{http_code}' $R https://abc.conspectus.cyclebyte.dev/api/events)\" = 404"
check "unknown host refused (sniStrict / no route)" "! curl -fsk --resolve evil.example:443:127.0.0.1 https://evil.example/healthz"
check "TLS 1.1 refused" "! curl -sk --tlsv1.1 --tls-max 1.1 $R https://conspectus.cyclebyte.dev/healthz"
}
check "MQTTS: TLS on 8883" "echo | openssl s_client -connect 127.0.0.1:8883 -servername abc.conspectus.cyclebyte.dev 2>/dev/null | grep -q 'BEGIN CERTIFICATE'"
check "no other published ports" "test \"\$(docker ps --filter label=com.docker.compose.project=$P --format '{{.Ports}}' | grep -o '0.0.0.0:[0-9]*' | sort -u | tr '\n' ' ')\" = '0.0.0.0:443 0.0.0.0:80 0.0.0.0:8883 '"
check "api runs as non-root, read-only, no capabilities" "docker inspect ${P}-api-1 --format '{{.Config.User}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}}' | grep -q '^node true \[ALL\]'"
check "npm absent from the runtime image" "! docker exec ${P}-api-1 sh -c 'command -v npm'"
check "production config refuses the dev master key" "docker run --rm -e NODE_ENV=production -e CONSPECTUS_MASTER_KEY=dev-only-insecure-master-key-change-me conspectus/app:smoke node -e \"import('/app/packages/shared/src/config.ts').then(m=>m.loadConfig())\" 2>&1 | grep -q 'must be set in production'"

echo "== backup"
dc --profile backup run --rm backup
dump=$(ls "$WORK/backups"/control-*.dump | head -1)
check "backup written and verified" "test -s '$dump'"
echo "== restore drill"
if sh scripts/restore-drill.sh "$dump" conspectus/postgis:smoke; then echo "  ok    restore drill"; else echo "  FAIL  restore drill"; fail=1; fi

if [ "$fail" -ne 0 ]; then echo "Production smoke test FAILED"; dc logs --tail 40 traefik api; exit 1; fi
echo "Production smoke test passed."
