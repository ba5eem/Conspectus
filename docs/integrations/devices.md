# Connecting devices

Everything a researcher needs is on the event's **Devices → Connect devices** panel: endpoints, copy-ready snippets filled in with the event's address, enrollment tokens, QR provisioning and diagnostics. The OpenAPI document for the event is downloadable there too.

## 1. Credentials

- **Register devices** manually or by CSV (each gets its own token, shown once), or
- **Create an enrollment token** (limited device count and expiry; optional group) and let devices call `POST /api/v1/enroll` with `{"deviceId": "..."}`. Each gets its own token, or
- **Generate a QR code** for one device: a single-use code valid for 30 minutes, plus the endpoints. A setup app or device scans it and calls `/api/v1/enroll` with the code.

## 2. Test the connection

`GET https://<event-host>/api/v1/ping` with `Authorization: Bearer <device token>` returns the device id and the event's acceptance window and stores nothing. The **Diagnose** button on each device shows the last accepted message, the last refusal (missing, unknown, revoked or rotated token), recent validation errors and hints.

## 3. Send data

| Protocol | Endpoint | Acknowledgement |
|---|---|---|
| HTTPS | `POST /api/v1/telemetry` (1 message, array, or `{"messages": [...]}`, max 500) | HTTP 200 after commit, per-message results |
| WebSocket | `wss://<event-host>/api/v1/ws`, first frame `{"type":"auth","token":...}` | `ack` frame after commit |
| MQTT | `mqtts://<event-host>:8883`, user = event slug, password = token, topic `conspectus/v1/<event>/devices/<id>/telemetry`, QoS 1 | PUBACK after commit; results on `.../ack` |
| LoRaWAN | network-server webhook, see [lorawan.md](lorawan.md) | 200 after commit |

Rules that make data reliable:

1. Give every message a unique `message_id` when it's measured, and the measurement `timestamp`.
2. Keep messages until they're acknowledged as `accepted` or `duplicate`; resend with the same `message_id` otherwise.
3. Back off exponentially on network errors, 429 (honour `Retry-After`; keep batches under `limitPer10s`), 409 (event not live yet) and 5xx.
4. Don't retry `rejected` messages unchanged: fix the payload (see the validation errors).

Limits (free beta): 100 active devices per event; **one reading per device every 10 seconds**, judged by measurement time (a reading less than 9 s from another reading of the same device is refused with `"code": "reporting_interval"`; it isn't retried); 300 messages per device and 3000 per event per 10 seconds of upload traffic; timestamps from preflight start to event end, at most 5 minutes in the future. Conspectus can't recover data a device never recorded.

Offline buffering and batch uploads are fine: what counts is the spacing of the readings' timestamps, not how fast they arrive. A device that was offline for an hour can upload its 360 readings in a few batches (staying under 300 per 10 s per device). Faster reporting is planned for paid tiers: see `/pricing` (coming soon, no committed limits).

## SDKs and examples

- [Python SDK](../../sdk/python) (REST, MQTT; SQLite buffer) · [JavaScript SDK](../../sdk/javascript) (REST, WebSocket, MQTT; file or localStorage buffer)
- [Examples](../../examples): cURL, mosquitto, ESP32, Arduino, Raspberry Pi, sample payloads. Firmware examples are not hardware-validated.
