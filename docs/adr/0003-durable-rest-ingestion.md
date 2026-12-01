# ADR 0003: Durable REST ingestion with commit-before-ack

Status: accepted (2026-12-01)

## Decision
A `2xx` response to `POST /api/v1/ingest/:slug/telemetry` means every message marked `accepted` is committed (with `synchronous_commit=on`) to the event DB's `telemetry_raw` table. Idempotency comes from a unique `(device_id, message_id)` key with `ON CONFLICT DO NOTHING`, and repeats are reported as `duplicate`. Processing (normalization, alerts) is asynchronous: the event worker polls unprocessed rows, which works as a transactional outbox. Redis isn't on the durability path.

Responses: `200` with per-message results (`accepted` / `duplicate` / `rejected` and errors); `400` for malformed envelopes; `401` for a bad token; `409` when the event isn't accepting data; `413` for oversized batches; `503` with `Retry-After` when the event DB is unavailable.

Out-of-order handling: device state and alerts are ordered by measurement time (`measured_at`), not arrival time. Late messages are stored and exported but don't move the latest position backwards.

## Consequences
Throughput is bounded by the event DB's commit rate, which is far above expected load (a few to hundreds of messages per second). Batching (up to 500 messages per request, one transaction) amortizes commits.
