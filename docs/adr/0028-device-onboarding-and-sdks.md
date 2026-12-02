# ADR 0028: Device onboarding, diagnostics and SDKs

**Status:** accepted (S22, 2026-12-02)

## Context

SPEC §10 and §12 require self-enrollment with restricted tokens, connectivity testing, event-specific API documentation, QR provisioning that doesn't expose long-lived credentials, and SDKs and examples with buffering, retry and backoff. Researchers must be able to connect devices without contacting the operator.

## Decisions

- **Enrollment tokens** live in the event DB (destroyed with it): hashed, prefix shown, with a device limit, an expiry capped at the event expiry, an optional group, and revocation. Enrolling uses the same `createDevice()` path as manual registration, so the 100-device cap and its lock apply. Token usage is incremented inside that transaction, so a failed registration doesn't consume a slot. Abuse limits: 30 attempts per minute per address (checked before any lookup), 60 per token, 20 active tokens per event.
- **QR provisioning** = a single-device enrollment code (`cxp_`, at most 1 hour) plus public endpoints. The QR never contains a device token; the device exchanges the code once over HTTPS. The code is rendered client-side (`qrcode`, MIT) so it never passes through a third party.
- **`GET /api/v1/ping`** authenticates a device token and reports the event window without storing anything: the connectivity test for firmware and SDKs.
- **Diagnostics**: each protocol records outcomes (time, protocol, refusal reason; never tokens or payloads) in Redis under `ev:<id>:*`, which destruction already purges. A rotated token's previous hash is kept only so diagnostics can say "this device uses its old token"; it never authenticates.
- **OpenAPI 3.1** generated per event (`packages/shared/src/openapi.ts`). The authenticated document includes the event's schema fields. The public event-host document lists endpoints only, because field names are private configuration. A contract test checks live responses against the document.
- **SDKs as self-contained folders** (`sdk/python`, `sdk/javascript`; SPEC §0.4: extractable, not published). One reliability model: timestamp and `message_id` assigned at `record()`; a persistent buffer; removal only after `accepted`/`duplicate`; dead letters for `rejected`; exponential backoff with jitter honouring `Retry-After`; batches shrink to the server's per-window allowance (the Python integration test found that a batch above the allowance could otherwise never succeed). Python uses only the standard library (SQLite buffer), with optional paho-mqtt. JavaScript has no required dependencies (file/localStorage buffer, HTTP/WS) and an optional `mqtt`. Python has no WebSocket transport (no stdlib client): use REST or MQTT.
- **Examples** (`examples/`) are labelled by validation level. The cURL and mosquitto scripts are executed by the test suite in throwaway containers. ESP32/Arduino/Raspberry Pi code is marked *not hardware-validated*.

## Consequences

Tests: `integration/onboarding.test.ts` (6), `integration/sdk-js.test.ts` (5), `integration/examples.test.ts` (3), Python SDK suite (7, `docker compose --profile sdk run --rm sdk-python`). Physical hardware and live LoRaWAN servers remain external validation (owner).
