#!/usr/bin/env sh
# Security scans (S28, ADR 0036). Everything runs in containers; results go to artifacts/security/ (git-ignored).
#   sh scripts/security-scan.sh            all checks
#   sh scripts/security-scan.sh deps       npm audit (all, then production dependencies only)
#   sh scripts/security-scan.sh image      Trivy vulnerability scan + CycloneDX SBOM of the production runtime image
#   sh scripts/security-scan.sh lint       hadolint (Dockerfiles), shellcheck (scripts), compose config validation
#   sh scripts/security-scan.sh gate       deps + image, then the release gate (scripts/release-gate.ts, ADR 0043)
# Exit code: non-zero if a scan finds HIGH/CRITICAL issues or a scanner fails (STRICT=0 reports only).
# The gate decides releases: it fails on HIGH/CRITICAL production findings, fixed or not, unless an
# unexpired exception in security/exceptions.json covers them, and treats a scanner error as a failure.
set -eu
cd "$(dirname "$0")/.."
OUT=artifacts/security
mkdir -p "$OUT"
TRIVY=aquasec/trivy:0.77.0
HADOLINT=hadolint/hadolint:v2.15.1
SHELLCHECK=koalaman/shellcheck-alpine:v0.11.0
IMAGE=${IMAGE:-conspectus/app:runtime-scan}
STRICT=${STRICT:-1}
what=${1:-all}
fail=0

deps() {
  echo "== npm audit (all dependencies)"
  docker compose run --rm -T tools npm audit --no-fund > "$OUT/npm-audit.txt" 2>&1 || true
  tail -3 "$OUT/npm-audit.txt"
  echo "== npm audit (production dependencies, high and critical)"
  if ! docker compose run --rm -T tools npm audit --omit=dev --audit-level=high > "$OUT/npm-audit-prod.txt" 2>&1; then
    tail -20 "$OUT/npm-audit-prod.txt"; fail=1
  else tail -1 "$OUT/npm-audit-prod.txt"; fi
  # Machine-readable report for the gate. npm exits non-zero when it finds issues, so the exit code is not
  # used; the gate checks the JSON is a real audit result (a network or registry error is not "clean").
  rm -f "$OUT/npm-audit-prod.json"
  docker compose run --rm -T tools npm audit --omit=dev --json > "$OUT/npm-audit-prod.json" 2> "$OUT/npm-audit-prod.err" || true
}

image() {
  echo "== build production runtime image ($IMAGE)"
  docker build -q --target runtime -t "$IMAGE" --label io.conspectus.managed=true . > /dev/null
  tar="$OUT/runtime-image.tar"
  docker save -o "$tar" "$IMAGE" # scanned offline from a tarball: Trivy never gets the Docker socket
  cache="-v conspectus-trivy-cache:/root/.cache/trivy"
  docker volume create --label io.conspectus.managed=true conspectus-trivy-cache > /dev/null
  echo "== Trivy: OS and npm vulnerabilities (HIGH, CRITICAL)"
  # shellcheck disable=SC2086
  if ! docker run --rm $cache -v "$PWD/$OUT:/out" "$TRIVY" image --quiet --input /out/runtime-image.tar \
      --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 --format table --output /out/trivy-runtime.txt; then
    fail=1
  fi
  [ -f "$OUT/trivy-runtime.txt" ] && cat "$OUT/trivy-runtime.txt"
  echo "== Trivy: JSON report for the release gate (HIGH, CRITICAL, including unfixed)"
  rm -f "$OUT/trivy-runtime.json"
  # shellcheck disable=SC2086
  if ! docker run --rm $cache -v "$PWD/$OUT:/out" "$TRIVY" image --quiet --input /out/runtime-image.tar \
      --scanners vuln --severity HIGH,CRITICAL --exit-code 0 --format json --output /out/trivy-runtime.json; then
    echo "Trivy failed (scanner error): no report"; rm -f "$OUT/trivy-runtime.json"; fail=1
  fi
  echo "== SBOM (CycloneDX) -> $OUT/sbom-runtime.cdx.json"
  # shellcheck disable=SC2086
  docker run --rm $cache -v "$PWD/$OUT:/out" "$TRIVY" image --quiet --input /out/runtime-image.tar \
    --format cyclonedx --output /out/sbom-runtime.cdx.json
  echo "== Trivy: repository config and secrets (Dockerfile, compose, Terraform)"
  # shellcheck disable=SC2086
  docker run --rm $cache -v "$PWD:/src:ro" -v "$PWD/$OUT:/out" "$TRIVY" fs --quiet --scanners misconfig,secret \
    --skip-dirs /src/node_modules --skip-dirs /src/artifacts --skip-dirs /src/infrastructure/dev-certs \
    --severity HIGH,CRITICAL --format table --output /out/trivy-config.txt /src || true
  cat "$OUT/trivy-config.txt"
  rm -f "$tar"
  docker image rm "$IMAGE" > /dev/null 2>&1 || true
}

lint() {
  echo "== hadolint"
  for f in Dockerfile $(find infrastructure sdk -name Dockerfile -not -path '*/node_modules/*'); do
    out=$(docker run --rm -i "$HADOLINT" hadolint --failure-threshold error - < "$f") || fail=1
    if [ -n "$out" ]; then echo "$out" | sed "s|^-|$f|"; else echo "$f: ok"; fi
  done
  echo "== shellcheck"
  docker run --rm -v "$PWD:/mnt:ro" -w /mnt "$SHELLCHECK" shellcheck -S warning scripts/*.sh || fail=1
  echo "== compose config"
  docker compose config -q && echo "compose.yaml: ok"
  if [ -f compose.production.yaml ]; then
    docker compose -f compose.production.yaml --env-file .env.production.example --profile monitoring --profile backup \
      config --format json | docker compose run --rm -T tools node scripts/check-production-compose.ts || fail=1
  fi
}

gate() {
  echo "== release gate"
  docker compose run --rm -T tools node scripts/release-gate.ts --npm "$OUT/npm-audit-prod.json" --trivy "$OUT/trivy-runtime.json" \
    --exceptions security/exceptions.json | tee "$OUT/release-gate.txt"
  # tee hides the exit code; read the verdict line instead
  grep -q '^release gate: PASS' "$OUT/release-gate.txt" || { echo "Release gate failed (details in $OUT/release-gate.txt)."; exit 1; }
}

case "$what" in
  deps) deps ;;
  image) image ;;
  lint) lint ;;
  gate) deps; image; gate ;;
  all) deps; lint; image; gate ;;
  *) echo "usage: $0 [all|deps|image|lint]"; exit 2 ;;
esac

if [ "$fail" -ne 0 ]; then
  echo "Security scan found issues (details in $OUT/)."
  [ "$STRICT" = "1" ] && exit 1
fi
echo "Security scan done (reports in $OUT/)."
