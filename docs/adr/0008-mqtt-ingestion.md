# ADR 0008: MQTT ingestion through an embedded broker (Aedes) with commit-before-PUBACK

Status: accepted (2026-12-01)

## Context
The spec lists Eclipse Mosquitto as the preferred MQTT broker, and §12 requires that "a successful application-level acknowledgement must indicate that telemetry has been durably accepted" and that transport acks not be confused with persistence. Device credentials, event isolation and validation already exist in the REST pipeline.

## Options
1. **Mosquitto plus a bridge subscriber.** Mosquitto sends PUBACK as soon as it holds the message, so the PUBACK means nothing about persistence. Authenticating per-event device tokens needs an auth plugin (go-auth or dynamic-security) that's kept in sync with each event DB. That adds a container (about 10 MB) plus plugin configuration, and a second credential store to keep consistent and revoke.
2. **Embedded Aedes broker in the API process (chosen).** `authorizePublish` runs before the broker sends PUBACK/PUBREC, so we commit to the event DB inside it. **For QoS 1 and 2, the transport acknowledgement then means the data is durably stored.** Authentication reuses the same token lookup against the event's own DB, and revocation is immediate.

## Decision
Option 2. Aedes is MIT-licensed and maintained (moscajs). It runs inside `api` (+~10 MiB measured; no new container) and reuses the event DB pools and event-network attachments.

- CONNECT: `username` = event slug, `password` = device token. Bad or revoked tokens and unknown events get CONNACK 4; events that aren't live get CONNACK 5.
- ACL: publish only to `conspectus/v1/<slug>/devices/<device_id>/telemetry`; subscribe only to `.../ack`. Other subscriptions get SUBACK 0x80. Publishing to another topic, or with retain, disconnects the client.
- Payload: same as REST (object, array or `{"messages": [...]}`, at most 500 messages, 1 MiB per packet). It goes through the shared `ingest-core.ts`: validation, idempotency on `(device, message_id)`, duplicates and the event window.
- Results: per-message `accepted`/`duplicate`/`rejected` results are published at QoS 1 to the device's ack topic, because MQTT 3.1.1 has no negative PUBACK. Envelope errors (bad JSON) are also stored in the bounded rejected table.
- Failures (event DB unavailable, device revoked mid-session): no PUBACK, and the connection is closed. QoS ≥ 1 clients redeliver after reconnecting, so nothing acknowledged is lost.
- A sweep every 3 s disconnects sessions whose token was revoked or rotated, or whose event is no longer live.
- TLS: `mqtts://` on 8883 when a certificate is mounted (`scripts/dev-certs.sh` for development). In production, TLS can terminate here or at Traefik (TCP router, SNI) once deployment work starts.
- QoS 0 is stored the same way, but the device gets no acknowledgement: best effort.

## Consequences
- An MQTT failure mode shares a process with the HTTP API. That's acceptable at the target scale (about 1 researcher a month). The module is self-contained, so it can move into its own `ingest` container (attached to event networks like the API) if needed.
- Aedes sessions and QoS 2 state live in memory. Restarting the API drops sessions; clients reconnect and resend unacknowledged messages. No acknowledged data is lost, because acknowledgement implies a commit.
- This deviates from the preferred Mosquitto: justified by reliability (true commit-before-ack) and a single credential store.
