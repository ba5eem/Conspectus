# ADR 0016: LoRaWAN through network-server webhooks, matched by DevEUI

Status: accepted (2026-12-01)

## Context
§10 asks for LoRaWAN integration through gateways and states "Do not build a complete LoRaWAN network server. Provide practical gateway or network-server integration examples and authenticated forwarding adapters." It also asks for trusted schema handling rather than executing arbitrary user-supplied code.

## Decision
- **Integration point:** the network server's HTTP integration, not raw gateway packets. Packet forwarders would require us to implement MAC, joins, keys and deduplication, which is a network server. Two adapters cover the common open options: **The Things Stack v3** webhooks and **ChirpStack v4** HTTP integration. Both are pure functions in `packages/shared/src/lorawan.ts`.
- **Endpoint:** `POST /api/v1/ingest/<slug>/lorawan/<ttn|chirpstack>`, also `/api/v1/lorawan/<kind>` on the event host (ADR 0011).
- **Authentication:** a per-event **integration token** (`cxi_…`, stored hashed in the event DB, bound to one kind, revocable and rotatable), sent as `Authorization: Bearer`, which both servers support as a custom header. Device tokens aren't involved: one integration delivers for many devices.
- **Device matching:** by **DevEUI**, a new unique `devices.dev_eui` column (event migration `0007`), set in the device form or CSV. Unknown or revoked DevEUIs are stored as rejected and answered with **202**, so the network server doesn't retry.
- **Message mapping:**
  - Decoded fields come from the network server's payload formatter or codec (flattened one level), or from the **built-in Cayenne LPP decoder**, a fixed well-known format and trusted code. No user decoder code ever runs.
  - Radio metadata is added as `lora_*` fields, taking the strongest gateway for RSSI and SNR.
  - The timestamp is the network server's receive time.
  - `message_id` is ChirpStack's `deduplicationId`, or DevEUI plus frame counter plus receive time for TTN, so webhook retries are idempotent duplicates.
- **Shared pipeline:** everything then goes through `ingest-core` (validation, commit before the 200, rejected store, worker, alerts, exports). Per-integration counters (last seen, accepted, rejected, ignored, last error) support connectivity checks.

## Consequences
- Works with any The Things Stack (community or enterprise) or ChirpStack deployment, with no Conspectus software near the gateways.
- Device time isn't available in standard uplinks, so `measured_at` is the network server's receive time (typically within a second of transmission). Devices that need exact sample times must include them in their payload, which then appears as a field.
- The adapters are tested against documented body formats and the simulator, not yet against a live network server; the guide says so.
- Other servers (Helium via ChirpStack, Actility, Loriot) would be new adapter functions plus a `kind` value.
