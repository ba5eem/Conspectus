# Conspectus integration examples

Working examples for connecting devices to a Conspectus event. Replace `EVENT_HOST` with your event's address and `DEVICE_TOKEN` with the device's token (both on the event's **Devices → Connect devices** panel). Every request needs a unique `message_id` and the measurement `timestamp`; resend anything not acknowledged with the same `message_id`.

| Example | Protocol | Validation status |
|---|---|---|
| [curl/](curl/) | HTTPS REST | ✅ Run against a local stack |
| [mqtt/](mqtt/) | MQTT over TLS (mosquitto clients) | ✅ Commands match the broker tested in `tests/integration/mqtt.test.ts`; script run against a local stack |
| [../sdk/python](../sdk/python) | REST, MQTT | ✅ Integration-tested in Docker |
| [../sdk/javascript](../sdk/javascript) | REST, WebSocket, MQTT | ✅ Integration-tested in Docker |
| [raspberry-pi/](raspberry-pi/) | Python SDK as a systemd service | ⚠️ Uses the tested Python SDK; **not run on a physical Raspberry Pi** |
| [esp32/](esp32/) | HTTPS REST with a RAM ring buffer | ⚠️ **Not hardware-validated**: written against the documented ESP32 Arduino core and ArduinoJson APIs, not compiled on a device by us |
| [arduino/](arduino/) | MQTT (PubSubClient) | ⚠️ **Not hardware-validated** |
| [payloads/](payloads/) | Sample messages and responses | ✅ Accepted by the test suite's schemas |
| LoRaWAN | The Things Stack / ChirpStack webhooks | Guide: `docs/integrations/lorawan.md` (validated with recorded formats and the simulator, not a live network server) |

## Run with Docker

The shell examples need only Docker:

```bash
docker run --rm -e EVENT_HOST=https://<event>.conspectus.cyclebyte.dev -e DEVICE_TOKEN=cxd_<token> \
  -v "$PWD/curl:/ex:ro" --entrypoint sh curlimages/curl:8.11.1 /ex/send.sh
docker run --rm -e HOST=<event>.conspectus.cyclebyte.dev -e EVENT=<event> -e DEVICE_ID=<id> -e DEVICE_TOKEN=cxd_<token> \
  -v "$PWD/mqtt:/ex:ro" --entrypoint sh eclipse-mosquitto:2.0.20 /ex/mosquitto.sh
```

(The repository's tests run both scripts in these images against a local stack: `tests/integration/examples.test.ts`.)

Firmware notes: keep a buffer of unsent messages, retry with exponential backoff, and keep the device clock correct (NTP or GPS). Timestamps more than 5 minutes in the future are rejected.

License: Apache-2.0.
