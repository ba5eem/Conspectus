# S2 handoff: WebSocket ingestion

Date: 2026-12-01 · Scope: the S2 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Endpoint:** `ws://conspectus.localhost:8080/api/v1/ingest/<slug>/ws` in development. It is `wss://` in production once TLS terminates in front of the API (deployment milestone). The event's Data tab and `websocketUrl` in the event API show the exact URL.
- **Authentication** (the token is never in the URL):
  - `Authorization: Bearer <device token>` on the upgrade, for devices, Python and Node.
  - Or a first frame `{"type":"auth","token":"…"}` within 5 s, for browsers.
- **Protocol:**

  | Direction | Frame | Meaning |
  |---|---|---|
  | server → device | `{"type":"ready","event","device_id","max_batch":500,"max_frame_bytes":1048576}` | authenticated |
  | device → server | `{"type":"telemetry","ref":"r1","messages":[…]}` (or `"message":{…}`) | same payload as REST |
  | server → device | `{"type":"ack","ref":"r1","accepted","duplicates","rejected","results":[…],"received_at"}` | **sent only after the commit**, in send order |
  | device → server | `{"type":"ping","ref"}` → `{"type":"pong","ref"}` | app-level keepalive |
  | server → device | `{"type":"error","ref","code","message"}` | `bad_frame`, `unknown_type`, `already_authenticated` |

- **Close codes:**

  | Code | Meaning | Client should |
  |---|---|---|
  | 4401 | bad, revoked or rotated token; auth timeout; telemetry before auth | stop and get a new token |
  | 4404 | event not found (destroyed) | stop |
  | 4409 | event not accepting data | stop or retry later |
  | 4429 | more than 16 frames awaiting ack | slow down, reconnect |
  | 1009 | frame above 1 MiB | send smaller batches |
  | 1011 | temporarily unavailable | reconnect and resend un-acked frames |
  | 1001 | server shutting down | reconnect and resend |

- **Isolation:** a token works only for its own event. Revoking or rotating a token closes its connection within about 3 s, and so does destroying the event.
- **Shared pipeline:** REST, MQTT and WebSocket all go through `ingest-core.ts` into the same `telemetry_raw`, worker, alerts and exports.
- **Simulator:** `docker compose --profile sim run --rm simulator --protocol ws --event <slug> --device <id>:<token>`. It uses Node's built-in WebSocket with first-frame auth, the browser path.

Quick test from a container on the control network:

```bash
docker run --rm -it --network conspectus_control node:24-alpine node -e '
const ws = new WebSocket("ws://api:3000/api/v1/ingest/<slug>/ws");
ws.onopen = () => ws.send(JSON.stringify({type:"auth", token:"<device-token>"}));
ws.onmessage = (e) => { const f = JSON.parse(e.data); console.log(f);
  if (f.type === "ready") ws.send(JSON.stringify({type:"telemetry", ref:"r1", message:{message_id:"m-1", timestamp:new Date().toISOString(), latitude:10.31, longitude:123.97}}));
  if (f.type === "ack") ws.close(); };'
```

## Tests

11 new tests in `tests/integration/websocket.test.ts` (traceability: `docs/TRACEABILITY.md` § S2). Full suite: 68/68; Playwright: 3/3.

## Decision

[ADR 0009](adr/0009-websocket-ingestion.md): WebSocket runs on the API port through `@fastify/websocket`, with header or first-frame auth and ack-after-commit frames processed in order per connection. It adds about 3 MiB to `api` and no new container.

## Limitations

- WebSocket runs in the API process, like MQTT.
- Each connection processes one frame at a time. Throughput per device is one commit at a time, so batch for high rates. Measured locally: 10 pipelined frames acknowledged in about 40 ms. No load benchmark yet.
- `wss://` in production depends on the TLS and Traefik work in the deployment milestone. Development is plain `ws://` on localhost.
- The dashboard still refreshes by 2 s polling (ADR 0006). WebSocket push for the live map is separate work.
- The simulator (built-in WebSocket client, the same calls as the snippet above) and the `ws` library are tested against the real stack. The snippet itself wasn't run separately. ESP32 or Arduino WebSocket clients haven't been tested on hardware.
