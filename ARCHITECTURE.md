# Architecture

Everything runs in Docker (ADR 0001). The platform has a persistent **control plane** and per-event **event stacks** that are created and destroyed on demand.

```
             browser / devices / simulator
                        │  HTTP :8080
                        ▼
  ┌──────────── control network (conspectus_control) ─────────────┐
  │  api (Fastify + SPA)   orchestrator ── /var/run/docker.sock   │
  │     │   │   │               │                                 │
  │  postgres  redis  mailpit   │  (control DB: users, sessions,  │
  │  (control)                  │   events, encrypted creds,      │
  └─────┼───────────────────────┼──receipts, audit)───────────────┘
        │ api is attached to    │ creates/removes (labelled
        │ each event network    ▼ io.conspectus.event=<id>)
  ┌──── event network cx-ev-<id>-net (internal, no egress) ───┐
  │  cx-ev-<id>-db (PostGIS, own volume + credentials)        │
  │  cx-ev-<id>-worker (normalize, geofence/threshold alerts) │
  └───────────────────────────────────────────────────────────┘
```

## Services

| Service | Role | Docker socket |
|---|---|---|
| `api` | Auth, events, schema, devices, geofences, alerts, exports, ingestion endpoint; serves the SPA | no |
| `orchestrator` | Lifecycle state machine, provisioning, teardown, reconciliation | yes (only service) |
| `postgres` | Control-plane DB (Conspectus PostGIS image) | no |
| `redis` | Rate limiting, orchestrator wake-ups | no |
| `mailpit` | Dev SMTP and inbox for login codes | no |
| per-event `db` | Research data, schema, devices, geofences, alerts | no |
| per-event `worker` | Processes raw telemetry from the event DB | no |
| `simulator` (profile `sim`) | Simulated devices hitting the real ingestion API | no |

## Key flows

- **Control vs. data separation.** The API never calls Docker. It writes the desired state (an event row and its state) to the control DB. The orchestrator polls the DB (and gets Redis wake-ups) and moves events through the lifecycle with compare-and-set state transitions and leases, so work survives restarts and duplicate runs (ADR 0002).
- **Provisioning.** Create a labelled internal network and volume, generate a DB password (stored AES-256-GCM-encrypted in the control DB), start the PostGIS container (small tuning, memory and PID limits), start the worker (read-only, non-root, all capabilities dropped), wait for both healthchecks (the worker runs the event-schema migrations), then attach the API container to the event network. Each step is idempotent: existing resources are found by deterministic name.
- **Ingestion** (ADR 0003). `POST /api/v1/ingest/:slug/telemetry` with a per-device bearer token. The payload is validated against the event schema, then inserted into the event DB's `telemetry_raw` with a unique `(device_id, message_id)`. The response is sent after the transaction commits. Duplicates are reported as `duplicate`, rejects are stored in a bounded table. The worker processes unprocessed rows: it extracts lat/lon via the schema mapping, updates the latest device state ordered by measurement time (so out-of-order data can't move a device backwards), and evaluates geofences (PostGIS `ST_Contains`) and threshold rules.
- **Teardown.** Revoke access, detach the API, remove the worker, DB container, volume and network, verify each removal with inspect returning 404, purge Redis keys, and write a deletion receipt. Destroyed is terminal: a stale job can't re-provision. Reconciliation removes labelled resources whose event is destroyed or unknown.
- **Isolation.** Each event has its own network (internal, so no internet egress), DB container, credentials and volume. Device tokens are scoped to one event's DB. Every API request checks event ownership on the server.

## Repository

See `AGENTS.md` (code layout). There is one root `package.json` and one app image (`conspectus/app`) used by every Node service, so they share layers (ADR 0005).
