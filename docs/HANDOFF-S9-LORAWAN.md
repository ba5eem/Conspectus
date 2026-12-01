# S9 handoff: LoRaWAN adapters

Date: 2026-12-01 · Scope: the S9 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Devices:** optional **DevEUI** per device (form and CSV `dev_eui`; unique per event; any case or separators).
- **Data tab → LoRaWAN network servers:**
  - Add an integration for **The Things Stack** or **ChirpStack**, with a decoder of network-decoded, built-in **Cayenne LPP**, or none.
  - The token is shown once. Rotate and revoke are available.
  - Each integration shows its webhook URL (event host), the header, live counters (last uplink, accepted, rejected, ignored, last problem) and step-by-step setup for each server.
- **Webhooks:**
  - URL: `/api/v1/lorawan/<ttn|chirpstack>` on the event host (or `/api/v1/ingest/<slug>/lorawan/<kind>`).
  - Uplinks go through the shared pipeline: committed before the 200, idempotent on network-server retries, schema-validated.
  - Radio metadata is stored as `lora_*` fields.
  - Non-uplink events are ignored (202). Unknown DevEUIs are rejected with 202, so there's no retry storm.
- **Simulator:** `--protocol ttn|chirpstack --device <DevEUI>:<integration token>` emulates the network server: Cayenne LPP payloads plus decoded objects, from two gateways.
- **Guide:** [docs/integrations/lorawan.md](integrations/lorawan.md), with console settings, the response table, and simulator and curl examples.

## Tests

- `tests/unit/lorawan.test.ts`: 5 tests. Cayenne LPP against the documentation's reference vectors, plus the TTN and ChirpStack mapping, retries, ignored events and invalid bodies.
- `tests/integration/lorawan.test.ts`: 8 tests:
  - DevEUI registration and validation
  - TTN and ChirpStack end to end, duplicates on retry, the Cayenne LPP decoder
  - unknown DevEUI, schema rejection, 400s
  - token auth (missing, wrong, wrong kind, other event, revoked, rotated) and owner-only management
  - the event-host route, and the simulator in both modes
- `tests/unit/hosts.test.ts` covers the LoRaWAN event-host paths, and Playwright creates an integration in the UI.

## Decision

[ADR 0016](adr/0016-lorawan-adapters.md): network-server webhooks rather than gateway packets (Conspectus is not a network server), DevEUI matching, per-event integration tokens, built-in Cayenne LPP as the only decoder that runs here.

## Limitations

- **Not tested against a live The Things Stack or ChirpStack, or physical devices.** Validated against documented formats and the simulator.
- `measured_at` is the network server's receive time; standard uplinks carry no device sample time.
- Downlinks (sending commands to devices) aren't supported.
- Only TTN and ChirpStack adapters exist; Helium works through ChirpStack.
