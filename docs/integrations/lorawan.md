# LoRaWAN integration guide

Conspectus is **not** a LoRaWAN network server. Your network server (The Things Stack or ChirpStack) handles gateways, joins, security and deduplication, then forwards each uplink to your Conspectus event over HTTPS. Conspectus matches the uplink to a device by **DevEUI** and stores it like any other telemetry: it's validated against your schema, deduplicated and committed before the 200 response.

> **Validation status:** the adapters are tested against webhook bodies that follow the documented formats of The Things Stack v3 and ChirpStack v4, and against the built-in simulator acting as both. They have **not** been tested end to end against a live network server or physical LoRaWAN hardware yet.

## 1. Prepare the event

1. **Devices tab:** register each device with its **DevEUI** (16 hex digits; dashes and case don't matter). CSV upload: add a `dev_eui` column.
2. **Schema tab:** add fields for the values your decoder produces (for example `temperature_1`). Map latitude and longitude if your devices report position.
   - Every uplink also carries radio metadata: `lora_rssi`, `lora_snr`, `lora_gateways`, `lora_f_cnt`, `lora_f_port`, `lora_sf` and `lora_frequency`.
   - Add these to the schema or keep "additional fields" set to *keep*.
3. **Data tab → LoRaWAN network servers:** add an integration. Choose the network server and the decoder:
   - **Network server decoded payload** (default): uses the network server's payload formatter output (TTN `decoded_payload`, ChirpStack `object`). Nested objects are flattened, so `{"gps": {"latitude": 1}}` becomes `gps_latitude`.
   - **Cayenne LPP (built in):** Conspectus decodes the raw payload. Fields are named `<type>_<channel>` (for example `temperature_1`, `humidity_3`), and GPS gives `latitude_<ch>`, `longitude_<ch>` and `altitude_<ch>`.
   - **None:** stores only the raw payload (`lora_payload_b64`) and radio metadata.
   - Conspectus never runs decoder code you upload.
4. Copy the **token**. It's shown only once; you can rotate it later.

## 2a. The Things Stack (v3)

Console → your application → **Integrations → Webhooks → Add webhook → Custom webhook**:

| Setting | Value |
|---|---|
| Webhook format | JSON |
| Base URL | `https://<event-slug>.conspectus.cyclebyte.dev/api/v1/lorawan/ttn` (the Data tab shows the exact URL) |
| Additional headers | `Authorization`: `Bearer <token>` |
| Enabled messages | **Uplink message** (path empty). Other message types are accepted and ignored. |

## 2b. ChirpStack (v4)

Application → **Integrations → HTTP → Add**:

| Setting | Value |
|---|---|
| Payload encoding | JSON |
| Event endpoint URL | `https://<event-slug>.conspectus.cyclebyte.dev/api/v1/lorawan/chirpstack` |
| Headers | `Authorization`: `Bearer <token>` |

ChirpStack appends `?event=up|join|status|…`. Only `up` is stored; other events get `202 ignored`.

## 3. Responses (what your network server sees)

| Status | Meaning |
|---|---|
| `200 {"status":"accepted"}` | Committed to the event database. |
| `200 {"status":"duplicate"}` | A retry of an uplink already stored (same TTN DevEUI, frame counter and receive time; same ChirpStack `deduplicationId`). |
| `200 {"status":"rejected","errors":[…]}` | Processed but failed schema validation. Kept under Data → Rejected messages. |
| `202 {"status":"rejected"}` | Unknown or revoked DevEUI. This isn't an error, so the network server doesn't retry forever. Register the device to start receiving it. |
| `202 {"status":"ignored"}` | Not an uplink (join, ack, status…). |
| `400` | Malformed body (no DevEUI or time). |
| `401` | Missing, wrong, revoked or wrong-kind integration token. |
| `409` | The event isn't accepting data (outside the preflight-to-end window). |

The Data tab shows each integration's last uplink time, accepted/rejected/ignored counts and the last problem, which helps with connectivity testing.

## 4. Try it without hardware

```bash
docker compose --profile sim run --rm simulator --protocol ttn --event <slug> --device <DevEUI>:<integration token>
```

The simulator sends TTN-format (or `--protocol chirpstack`) uplinks with Cayenne LPP payloads (temperature channel 1, GPS channel 2, analog channel 3) and a matching decoded payload, from two simulated gateways.

Or with curl:

```bash
curl -X POST https://<slug>.conspectus.localhost:8443/api/v1/lorawan/ttn --cacert infrastructure/dev-certs/ca.crt \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d '{"end_device_ids":{"dev_eui":"70B3D57ED0051001"},"uplink_message":{"f_port":1,"f_cnt":1,"received_at":"2026-12-01T10:00:00Z","frm_payload":"AWcA4Q==","decoded_payload":{"temperature_1":22.5},"rx_metadata":[{"rssi":-97,"snr":6.2}]}}'
```
