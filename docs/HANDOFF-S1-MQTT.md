# S1 handoff: MQTT ingestion

Date: 2026-12-01 · Scope: the S1 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Endpoint:** `mqtt://localhost:1883`, and `mqtts://<slug>.conspectus.localhost:8883` after `sh scripts/dev-certs.sh` (TLS terminated by Traefik since S4). Both are bound to 127.0.0.1 in development.
- **Credentials:** username = event slug, password = device token (the same token used for REST).
- **Topics:**
  - publish `conspectus/v1/<slug>/devices/<device_id>/telemetry`
  - subscribe `conspectus/v1/<slug>/devices/<device_id>/ack` for per-message results
- **Delivery semantics:**

  | QoS | Meaning of the transport ack | Notes |
  |---|---|---|
  | 1 (recommended) | PUBACK = committed to the event DB | Redelivered after reconnect if no PUBACK arrived |
  | 2 | PUBREC = committed | Supported; no advantage over QoS 1 because ingestion is idempotent on `message_id` |
  | 0 | none | Stored the same way, best effort |

  Validation failures still get a PUBACK, because the message was processed. They appear as `rejected` on the ack topic and in the Data tab's rejected list. If the event DB is unavailable, or the device is revoked mid-session, there's no PUBACK and the connection is closed.
- **Isolation:** a device can't connect to another event, subscribe to anything except its own ack topic, or publish to any other topic. Revoking or rotating a device disconnects it within about 3 s, and so does destroying the event.
- **Shared pipeline:** MQTT and REST messages land in the same `telemetry_raw`, are processed by the same event worker (alerts, map state) and appear in the same exports.
- **Simulator:** `docker compose --profile sim run --rm simulator --protocol mqtt --event <slug> --device <id>:<token>`
- **UI:** the event's Data tab shows broker URLs, the username and the topics.

Quick test with any MQTT client (mosquitto_pub shown, run in a container):

```bash
docker run --rm --network conspectus_control eclipse-mosquitto:2 mosquitto_pub -h api -p 1883 \
  -u <slug> -P <device-token> -q 1 -t 'conspectus/v1/<slug>/devices/<device_id>/telemetry' \
  -m '{"message_id":"m-1","timestamp":"2026-12-01T12:00:00Z","latitude":10.31,"longitude":123.97}'
```

## Tests

9 new tests in `tests/integration/mqtt.test.ts` (traceability: `docs/TRACEABILITY.md` § S1). Full suite: 57/57; Playwright: 3/3.

## Decision

[ADR 0008](adr/0008-mqtt-ingestion.md): an embedded Aedes broker instead of Mosquitto, so that the transport ack really means the data is durably stored, with one credential store. It costs about +10 MiB in `api` and no new container.

## Limitations

- MQTT runs in the API process. A broker crash would also restart HTTP. It can be split into its own container later.
- Sessions and QoS 2 state are in memory; an API restart drops them, and clients reconnect and resend.
- MQTT 5 features such as reason codes and response topics aren't used; the protocol behaviour targets MQTT 3.1.1 and 5 clients alike.
- Production TLS: Traefik TCP routing is in place since S4. A real certificate (`mqtts://<slug>.conspectus.cyclebyte.dev:8883`) comes with the deployment milestone.
- No load benchmark yet. Functional throughput in tests is about 40 messages in under 200 ms over two clients, locally.
