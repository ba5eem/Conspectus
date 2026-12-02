# ADR 0026: Free-beta limits, basic ingestion rate limits, signed receipts, lease recovery

**Status:** accepted (S20, 2026-12-02)

## Context

The S19 audit found that the free-beta limits in SPEC §4 were not enforced (31-day live window, no device cap, unlimited events per account), that ingestion had no rate limit, that preflight test data couldn't be cleared, that receipts couldn't be verified outside the platform, and that a crashed orchestrator left its leases blocking work for 3 minutes.

## Decisions

- **Limits in configuration, enforced in the API.** `BETA_MAX_LIVE_HOURS` (72), `BETA_MAX_DEVICES_PER_EVENT` (100 active, i.e. non-revoked), `BETA_EVENTS_PER_ACCOUNT` (1). "One provisioned event at a time" is read as *lifecycle windows may not overlap*: an account can reserve a later, non-overlapping event, which keeps advance scheduling (§20) possible. Device count is checked under an advisory lock in the event DB; CSV uploads are refused as a whole if they would exceed it. The operator's existing `eventsPerOwner` setting (total events) still applies on top.
- **Basic rate limits in `ingest-core`, shared by every protocol.** Fixed 10 s Redis windows per device (300 messages) and per event (3000), counted per message. A refused batch is refunded and nothing is stored, so a retry after the window is accepted. REST returns 429 with `Retry-After`; WebSocket answers with an `error` frame carrying the `ref` and keeps the connection; MQTT publishes the error on the ack topic and withholds PUBACK, so QoS ≥ 1 clients redeliver. The public demo is exempt. Adaptive and reserved capacity remains S25.
- **Preflight clearing deletes `is_test` rows only** (set at ingestion when `measured_at < starts_at`) plus derived state measured before the start. Research rows can't match by construction. Generated reports, analytics and archives are left as they are and the response says so.
- **Signed receipts.** Ed25519 key derived from the master key (HKDF-style HMAC, PKCS#8 seed); canonical JSON signature; public key at `/api/receipts/public-key`. Rejected alternatives: HMAC (not verifiable without the secret) and storing a separate key file (another secret to manage). Trade-off: rotating the master key rotates the receipt key.
- **Lease owner.** Claims record `lease_owner` (container hostname, stable across restarts). On start the orchestrator releases its own previous leases; provisioning and destruction are idempotent, so they rerun. Leases held by another instance still expire normally.

## Consequences

Tests: `tests/integration/beta-limits.test.ts` (limits, rate limits over REST and WebSocket, preflight clearing, receipt verification, kill-mid-provisioning, kill-mid-destruction, no recreation after destruction). Local recovery after a kill: seconds instead of 3 minutes.
