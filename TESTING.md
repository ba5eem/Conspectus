# Testing

All tests run in Docker. Vitest runs inside the `test` service, which talks to the real stack over the Compose network.

```bash
docker compose run --rm test                          # everything (starts the stack it depends on)
docker compose run --rm --no-deps test npm run test:unit   # unit only
docker compose run --rm --no-deps test npm run typecheck   # tsc
```

| Layer | Location | Notes |
|---|---|---|
| Unit | `tests/unit` | Pure logic: slug rules, schema validation, crypto, admission math |
| Integration | `tests/integration` | Real API, Postgres, Redis, Mailpit; login codes are read from the Mailpit API |
| Lifecycle | `tests/integration/*lifecycle*` | Real orchestrator: provision, ingest, destroy; verifies Docker resources through the socket |

The `test` container mounts the Docker socket **only** to verify that event containers, networks and volumes exist and are later removed.

CI (`.github/workflows/ci.yml`) runs gitleaks, typecheck and the full suite on every PR.

## Measurements

Local numbers from the dev Mac (Apple Silicon, Docker Desktop limited to 4 GB). **These aren't production numbers.**

### Control plane idle (M0, 2026-12-01)

| Container | Memory |
|---|---|
| api | 38 MiB |
| orchestrator | 38 MiB |
| postgres (control) | 24 MiB |
| redis | 10 MiB |
| mailpit | 15 MiB |
| **Total** | **~125 MiB** |

Images: `conspectus/app:dev` 331 MB; `conspectus/postgis:dev` 702 MB.

### Per-event overhead, provisioning and teardown time

Recorded in M1 (see below).
