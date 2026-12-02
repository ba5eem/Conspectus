#!/usr/bin/env sh
# Remove ONLY Conspectus resources: the compose project plus anything labelled
# io.conspectus.managed=true (per-event containers, networks, volumes).
# Never uses global prune. Pass --keep-volumes to keep the control DB.
set -eu
cd "$(dirname "$0")/.."
if [ "${1:-}" = "--keep-volumes" ]; then
  docker compose --profile test --profile sim --profile tools --profile monitoring down --remove-orphans
else
  docker compose --profile test --profile sim --profile tools --profile monitoring down --remove-orphans --volumes
fi
ids=$(docker ps -aq --filter label=io.conspectus.managed=true)
[ -n "$ids" ] && docker rm -f $ids
nets=$(docker network ls -q --filter label=io.conspectus.managed=true)
[ -n "$nets" ] && docker network rm $nets
if [ "${1:-}" != "--keep-volumes" ]; then
  vols=$(docker volume ls -q --filter label=io.conspectus.managed=true)
  [ -n "$vols" ] && docker volume rm $vols
fi
echo "Conspectus resources removed."
