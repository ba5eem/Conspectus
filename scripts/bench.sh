#!/bin/sh
# Conspectus benchmark suite (S27, ADR 0033). Everything runs in containers:
#   the bench driver and resource sampler in the `test` image, load in the `k6` image (profile `bench`).
#
#   sh scripts/bench.sh                     # all workloads (about 45 min on the dev Mac)
#   sh scripts/bench.sh steady1s burst      # selected workloads
#   DURATION_S=60 sh scripts/bench.sh steady1s   # shorter runs
#
# Workloads: steady1s steady5s twoevents viewers burst reconnect history exports demo provision
# Results: artifacts/bench/<run>/<workload>/ (git-ignored) plus results.json and results.md.
# Needs: the stack running (docker compose up -d) and no other live events (they hold capacity).
set -eu
cd "$(dirname "$0")/.."

ALL="provision steady5s steady1s viewers twoevents burst reconnect history exports demo"
WORKLOADS="${*:-$ALL}"
RUN="${BENCH_RUN:-$(date -u +%Y%m%dT%H%M%SZ)}"
OUT="artifacts/bench/$RUN"
DURATION_S="${DURATION_S:-180}"
mkdir -p "$OUT"
chmod 777 "$OUT" 2>/dev/null || true

VOL="-v $PWD/artifacts/bench:/bench"
drv() { docker compose run --rm -T -e HISTORY_MESSAGES -e PROVISION_TRIALS $VOL test node tests/performance/driver.ts "$@"; }

# Environment record (no host identifiers beyond CPU/memory/OS versions).
docker info --format '{"dockerVersion":"{{.ServerVersion}}","os":"{{.OperatingSystem}}","kernel":"{{.KernelVersion}}","arch":"{{.Architecture}}","cpus":{{.NCPU}},"memBytes":{{.MemTotal}}}' > "$OUT/environment.json"

for W in $WORKLOADS; do
  D="$OUT/$W"
  mkdir -p "$D"; chmod 777 "$D" 2>/dev/null || true
  echo "=== $W ($(date -u +%H:%M:%S))"
  SAMPLER="conspectus-bench-sampler-$W"
  docker rm -f "$SAMPLER" >/dev/null 2>&1 || true
  docker compose run -d --name "$SAMPLER" $VOL test node tests/performance/driver.ts sample "/bench/$RUN/$W" >/dev/null
  if [ "$W" = provision ]; then
    drv provision "/bench/$RUN/$W" || echo "!!! provision trials failed"
  else
    if drv prepare "$W" "/bench/$RUN/$W"; then
      JOBS=""
      if [ "$W" = exports ]; then
        JOBS="conspectus-bench-jobs"
        docker rm -f "$JOBS" >/dev/null 2>&1 || true
        docker compose run -d --name "$JOBS" $VOL test node tests/performance/driver.ts jobs "/bench/$RUN/$W" >/dev/null
      fi
      docker compose --profile bench run --rm -T \
        -e WORKLOAD="$W" -e SETUP="/bench/$RUN/$W/setup.json" -e OUT_DIR="/bench/$RUN/$W" \
        -e DURATION_S="$DURATION_S" -e RUN_TAG="$RUN-$W" \
        k6 run --quiet /scripts/load.js || echo "!!! k6 reported failures for $W (see k6-summary.json)"
      if [ -n "$JOBS" ]; then docker wait "$JOBS" >/dev/null; docker logs "$JOBS" | tail -3; docker rm "$JOBS" >/dev/null; fi
      drv finish "$W" "/bench/$RUN/$W" || echo "!!! finish failed for $W"
    else
      echo "!!! prepare failed for $W"
    fi
    # history keeps its event for the exports workload.
    [ "$W" = history ] && echo "$WORKLOADS" | grep -q exports || drv teardown || true
  fi
  touch "$D/stop"; docker wait "$SAMPLER" >/dev/null 2>&1 || true; docker rm "$SAMPLER" >/dev/null 2>&1 || true
done

drv teardown || true
drv report "/bench/$RUN"
echo "Results: $OUT/results.md"
