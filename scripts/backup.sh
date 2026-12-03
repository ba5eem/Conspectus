#!/usr/bin/env sh
# Control-plane backup (S29, docs/BACKUPS.md). Production only: runs the "backup" service of
# compose.production.yaml, which pg_dumps the control database to $BACKUP_DIR and prunes old dumps.
# Research data (event databases) is never backed up. Schedule with the systemd timer from Ansible.
set -eu
cd "$(dirname "$0")/.."
ENV_FILE=${ENV_FILE:-.env.production}
docker compose -f compose.production.yaml --env-file "$ENV_FILE" --profile backup run --rm backup
