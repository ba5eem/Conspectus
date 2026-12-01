# ADR 0009: WebSocket ingestion on the API port with ack-after-commit frames

Status: accepted (2026-12-01)

## Context
§10 lists secure WebSockets as a device transport, and §12 requires that an application acknowledgement means the telemetry is durably stored. §10 also says long-lived credentials shouldn't be exposed through URLs. REST (ADR 0003) and MQTT (ADR 0008) already share `ingest-core.ts`. There's no standard WebSocket telemetry protocol to follow, so we define a small one.

## Decision
- **Endpoint:** `GET /api/v1/ingest/<slug>/ws` in the `api` process, through `@fastify/websocket` (MIT, wraps `ws`). It shares the HTTP port, so it needs no new container or port, and it becomes `wss://` wherever TLS terminates for the API (Traefik in the deployment milestone).
- **Auth, never in the URL:**
  - `Authorization: Bearer <device token>` on the upgrade request. This is checked before the upgrade, so a bad token gets plain HTTP 401, an unknown event 404 and an event that isn't live 409.
  - Browsers can't set that header, so they may instead send `{"type":"auth","token":"…"}` as the first frame within 5 s. A wrong token, any other first frame, or silence closes with 4401.
  - Rejected alternatives: a token query parameter (leaks into logs), the `Sec-WebSocket-Protocol` header (a hack, and it's echoed back), and cookies (devices don't have sessions, and cookies would open cross-site WebSocket hijacking).
- **Frames** (JSON text):
  - `ready` after authentication, with `max_batch` and `max_frame_bytes`.
  - `telemetry` with an optional client `ref` and `messages: [...]` or `message: {...}`. The payload format is the same as REST.
  - `ack` echoes the `ref` with `accepted`/`duplicates`/`rejected` and per-message results. **It's sent only after the commit.**
  - `ping` → `pong` for clients without protocol-level ping.
  - `error` for malformed frames (also stored in the rejected table), unknown types, or a repeated `auth`.
- **Ordering and backpressure:** frames are processed one at a time per connection, so acks arrive in send order. More than 16 frames awaiting acknowledgement closes the connection with 4429. Frames are capped at 1 MiB (1009) and 500 messages.
- **Failures:** if the event DB is unavailable, the frame gets no ack and the socket closes with 1011. The client reconnects and resends; `message_id` idempotency makes that safe. A revoked or rotated token closes with 4401, an event that is no longer live with 4409 (4404 once it's destroyed).
- **Liveness:**
  - Each frame re-checks the token and the event.
  - A 3 s sweep closes connections that are revoked or whose event is no longer live, as MQTT does.
  - A 30 s ping terminates half-open connections.

## Consequences
- A third transport costs about 3 MiB in `api` (61 MiB measured) and no new service.
- WebSocket shares the API's failure domain, like MQTT. That's acceptable at the target scale.
- Per-connection serial processing limits each device's throughput to one commit at a time. That's fine for telemetry rates of a few messages per second, and devices can batch up to 500 messages per frame.
- This is for device ingestion only. Pushing live map updates to the dashboard over WebSocket (replacing 2 s polling, ADR 0006) is separate work.
