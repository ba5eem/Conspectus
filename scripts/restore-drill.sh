#!/usr/bin/env sh
# Restore drill (S29, docs/BACKUPS.md): restores a control-plane dump into a throwaway PostGIS container on an
# isolated network and prints row counts, without touching the running stack.
#   sh scripts/restore-drill.sh /var/backups/conspectus/control-<timestamp>.dump [image]
set -eu
dump=${1:?usage: restore-drill.sh <dump file> [postgis image]}
image=${2:-conspectus/postgis:dev}
name=conspectus-restore-drill
dir=$(cd "$(dirname "$dump")" && pwd)
file=$(basename "$dump")
cleanup() { docker rm -f "$name" > /dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker run -d --name "$name" --label io.conspectus.managed=true --network none \
  -e POSTGRES_PASSWORD=drill -e POSTGRES_USER=conspectus -e POSTGRES_DB=conspectus \
  -v "$dir/$file:/drill/$file:ro" "$image" > /dev/null
i=0; until docker exec "$name" pg_isready -U conspectus -d conspectus > /dev/null 2>&1; do i=$((i+1)); [ $i -gt 60 ] && { echo "database did not start"; exit 1; }; sleep 1; done
sleep 2
docker exec "$name" pg_restore -U conspectus -d conspectus --no-owner --exit-on-error "/drill/$file"
docker exec "$name" psql -U conspectus -d conspectus -At -c \
  "SELECT 'users', count(*) FROM users UNION ALL SELECT 'events', count(*) FROM events UNION ALL SELECT 'audit_log', count(*) FROM audit_log UNION ALL SELECT 'migrations', count(*) FROM schema_migrations"
echo "Restore drill OK: $file restored into a disposable container (removed on exit)."
