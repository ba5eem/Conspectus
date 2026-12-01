# ADR 0002: Per-event containers and a DB-driven orchestrator

Status: accepted (2026-12-01)

## Decision
- Each event gets its own PostGIS container, worker container, internal network (`internal: true`, no egress), named volume and random DB credentials. All are named `cx-ev-<shortid>-*` and labelled `io.conspectus.managed=true`, `io.conspectus.event=<uuid>`.
- Only the `orchestrator` mounts the Docker socket. The API writes intent (event rows, `destroy_requested_at`) to the control DB. The orchestrator reconciles every few seconds and on Redis wake-ups.
- State changes use compare-and-set (`UPDATE … WHERE state = $expected`) plus a lease (`lease_until`). A crashed provisioning or destroy run is retried after its lease expires. Every step looks up existing resources by name first, so retries are safe.
- `destroyed` is terminal and provisioning requires `state = 'provisioning'`, so stale jobs can't recreate an environment.
- The API container is attached to each event network so it can reach that event's DB. Event workers can't reach the control plane or other events.
- Event research configuration (schema versions, devices, geofences, rules, alerts) lives in the event DB, so destroying the DB destroys all of it. The control DB keeps only account and lifecycle metadata and deletion receipts.

## Alternatives
A shared PostGIS with a DB per event (the owner-approved fallback). It isn't needed unless measurements show 2 events don't fit. See TESTING.md for the measurements.

## Consequences
Provisioning takes seconds (container start plus initdb), not milliseconds. The memory cost per event is measured in TESTING.md.
