# M1 lifecycle demo: provision → ingest → teardown

Captured on 2026-12-01 on the dev Mac (Docker Desktop, 4 GB). Reproduce it with:

```bash
docker compose up --build -d
docker compose run --rm test node scripts/demo-lifecycle.ts up          # prints EVENT_ID=...
docker ps --filter label=io.conspectus.managed=true
docker compose run --rm test node scripts/demo-lifecycle.ts down <EVENT_ID>
```

Only resources labelled `io.conspectus.managed=true` are listed. Per-event resources are named `cx-ev-<shortid>-*`.

## 1. Before: control plane only

```text
$ docker ps --filter label=io.conspectus.managed=true --format 'table {{.Names}}	{{.Image}}	{{.Status}}'
NAMES                       IMAGE                    STATUS
conspectus-orchestrator-1   conspectus/app:dev       Up Less than a second (health: starting)
conspectus-api-1            conspectus/app:dev       Up 3 seconds (healthy)
conspectus-mailpit-1        axllent/mailpit:v1.21    Up 11 minutes (healthy)
conspectus-redis-1          valkey/valkey:8-alpine   Up 11 minutes (healthy)
conspectus-postgres-1       conspectus/postgis:dev   Up 11 minutes (healthy)

$ docker network ls --filter label=io.conspectus.managed=true
NETWORK ID     NAME                 DRIVER    SCOPE
38b4b4aa92f9   conspectus_control   bridge    local

$ docker volume ls --filter label=io.conspectus.managed=true
DRIVER    VOLUME NAME
local     conspectus_control-db
local     conspectus_tools-node-modules
```

## 2. Provision, configure and ingest

```text
[demo] created event field-demo-9b9437 (37bc7a00-c081-44c3-acc4-0337642a27fb); state=scheduled
[demo] provisioned in 3757 ms; state=active
[demo] resources: {"prefix":"cx-ev-onng95b8wu","db":"cx-ev-onng95b8wu-db","worker":"cx-ev-onng95b8wu-worker","network":"cx-ev-onng95b8wu-net","volume":"cx-ev-onng95b8wu-data"}
[demo] registered 4 devices
[demo] simulator: {"generated":180,"sent":191,"accepted":180,"duplicates":11,"rejected":0,"requests":180,"retries":0,"errors":[]}
[demo] alerts raised: 17
EVENT_ID=37bc7a00-c081-44c3-acc4-0337642a27fb
```

## 3. Provisioned: the event's own DB container, worker, network and volume

```text
$ docker ps --filter label=io.conspectus.managed=true --format 'table {{.Names}}	{{.Image}}	{{.Status}}'
NAMES                       IMAGE                    STATUS
cx-ev-onng95b8wu-worker     conspectus/app:dev       Up 4 seconds (healthy)
cx-ev-onng95b8wu-db         conspectus/postgis:dev   Up 6 seconds (healthy)
conspectus-orchestrator-1   conspectus/app:dev       Up 11 seconds (healthy)
conspectus-api-1            conspectus/app:dev       Up 14 seconds (healthy)
conspectus-mailpit-1        axllent/mailpit:v1.21    Up 12 minutes (healthy)
conspectus-redis-1          valkey/valkey:8-alpine   Up 12 minutes (healthy)
conspectus-postgres-1       conspectus/postgis:dev   Up 12 minutes (healthy)

$ docker network ls --filter label=io.conspectus.managed=true
NETWORK ID     NAME                   DRIVER    SCOPE
38b4b4aa92f9   conspectus_control     bridge    local
933a1bb0ecc8   cx-ev-onng95b8wu-net   bridge    local

$ docker volume ls --filter label=io.conspectus.managed=true
DRIVER    VOLUME NAME
local     conspectus_control-db
local     conspectus_tools-node-modules
local     cx-ev-onng95b8wu-data
```

Memory (`docker stats`, after ingesting 180 messages):

```text
cx-ev-onng95b8wu-worker 32.8MiB / 128MiB
cx-ev-onng95b8wu-db 111.7MiB / 192MiB
conspectus-orchestrator-1 41.53MiB / 192MiB
conspectus-api-1 48.09MiB / 256MiB
conspectus-mailpit-1 32.64MiB / 64MiB
conspectus-redis-1 32.89MiB / 64MiB
conspectus-postgres-1 83.18MiB / 256MiB
```

![Live map](../screenshots/event-map.jpg)

## 4. Teardown with a verified deletion receipt

```text
[demo] destroyed in 546 ms (orchestrator teardown 297 ms)
[demo]   ✓ revoke event access and device credentials (ingestion and dashboard closed) — field-demo-9b9437
[demo]   ✓ stop and remove event worker — cx-ev-onng95b8wu-worker
[demo]   ✓ stop and remove event database container — cx-ev-onng95b8wu-db
[demo]   ✓ remove research data volume (database files) — cx-ev-onng95b8wu-data
[demo]   ✓ remove event network — cx-ev-onng95b8wu-net
[demo]   ✓ purge cached event data (Redis) — ev:37bc7a00-c081-44c3-acc4-0337642a27fb:*
[demo]   ✓ erase event database credentials from control plane — events.db_password_enc
```

## 5. After: every event resource is removed

```text
$ docker ps --filter label=io.conspectus.managed=true --format 'table {{.Names}}	{{.Image}}	{{.Status}}'
NAMES                       IMAGE                    STATUS
conspectus-orchestrator-1   conspectus/app:dev       Up 4 seconds (healthy)
conspectus-api-1            conspectus/app:dev       Up About a minute (healthy)
conspectus-mailpit-1        axllent/mailpit:v1.21    Up 14 minutes (healthy)
conspectus-redis-1          valkey/valkey:8-alpine   Up 14 minutes (healthy)
conspectus-postgres-1       conspectus/postgis:dev   Up 14 minutes (healthy)

$ docker network ls --filter label=io.conspectus.managed=true
NETWORK ID     NAME                 DRIVER    SCOPE
38b4b4aa92f9   conspectus_control   bridge    local

$ docker volume ls --filter label=io.conspectus.managed=true
DRIVER    VOLUME NAME
local     conspectus_control-db
local     conspectus_tools-node-modules
```

`docker ps -a --filter name=cx-ev-onng95b8wu` returns 0 containers. The same checks run in CI in `tests/integration/lifecycle.test.ts` (manual destroy and automatic expiry), which inspects each container, network and volume by name and expects a 404.
