# Architecture

Everything runs in Docker (ADR 0001). The platform has a persistent **control plane** and per-event **event stacks** that are created and destroyed on demand.

```
             browser / devices / simulator
                        │  HTTP :8080 · HTTPS :8443 · MQTTS :8883 (traefik) · MQTT :1883 (api, dev)
                        ▼
  ┌──────────── control network (conspectus_control) ─────────────┐
  │  traefik (TLS, file provider, no socket) ──▶ api :3000/:1883  │
  │  api (Fastify + SPA)   orchestrator ── /var/run/docker.sock   │
  │     │   │   │               │                                 │
  │  postgres  redis  mailpit   │  (control DB: users, sessions,  │
  │  (control)                  │   events, encrypted creds,      │
  └─────┼───────────────────────┼──receipts, audit)───────────────┘
        │ api is attached to    │ creates/removes (labelled
        │ each event network    ▼ io.conspectus.event=<id>)
  ┌──── event network cx-ev-<id>-net (internal, no egress) ───┐
  │  cx-ev-<id>-db (PostGIS, own volume + credentials)        │
  │  cx-ev-<id>-worker (normalize, geofence/threshold alerts) │
  └───────────────────────────────────────────────────────────┘
```

## Services

| Service | Role | Docker socket |
|---|---|---|
| `traefik` | Reverse proxy and TLS termination for HTTP(S), WebSockets and MQTTS; security headers. Static file config | no |
| `api` | Auth, events, schema, devices, geofences, alerts, exports, REST and WebSocket ingestion, embedded MQTT broker (:1883); host-based event routing; serves the SPA | no |
| `orchestrator` | Lifecycle state machine, provisioning, teardown, reconciliation | yes (only service) |
| `postgres` | Control-plane DB (Conspectus PostGIS image) | no |
| `redis` | Rate limiting, orchestrator wake-ups | no |
| `mailpit` | Dev SMTP and inbox for login codes | no |
| per-event `db` | Research data, schema, devices, geofences, alerts | no |
| per-event `worker` | Processes raw telemetry from the event DB | no |
| `simulator` (profile `sim`) | Simulated devices hitting the real ingestion API | no |
| `prometheus`, `grafana` (profile `monitoring`) | Scrape the internal metrics endpoints of `api` (:9464), `orchestrator` (:3001) and `traefik` (:8082); alert rules; provisioned dashboard (ADR 0025) | no |

## Key flows

- **Control vs. data separation.** The API never calls Docker. It writes the desired state (an event row and its state) to the control DB. The orchestrator polls the DB (and gets Redis wake-ups) and moves events through the lifecycle with compare-and-set state transitions and leases, so work survives restarts and duplicate runs (ADR 0002).
- **Provisioning.** Create a labelled internal network and volume, generate a DB password (stored AES-256-GCM-encrypted in the control DB), start the PostGIS container (small tuning, memory and PID limits), start the worker (read-only, non-root, all capabilities dropped), wait for both healthchecks (the worker runs the event-schema migrations), then attach the API container to the event network. Each step is idempotent: existing resources are found by deterministic name.
- **Ingestion** (ADR 0003). `POST /api/v1/ingest/:slug/telemetry` with a per-device bearer token. The payload is validated against the event schema, then inserted into the event DB's `telemetry_raw` with a unique `(device_id, message_id)`. The response is sent after the transaction commits. Duplicates are reported as `duplicate`, rejects are stored in a bounded table. The worker processes unprocessed rows: it extracts lat/lon via the schema mapping, updates the latest device state ordered by measurement time (so out-of-order data can't move a device backwards), and evaluates geofences (PostGIS `ST_Contains`) and threshold rules.
- **MQTT ingestion** (ADR 0008). An embedded Aedes broker in `api`. A device connects with the event slug and its token, publishes to `conspectus/v1/<slug>/devices/<id>/telemetry`, and reads results on `.../ack`. The broker's `authorizePublish` hook runs the same ingestion core as REST and completes only after the commit, so the QoS 1 PUBACK means the data is durably stored. A 3-second sweep disconnects revoked devices and sessions of events that are no longer live.
- **WebSocket ingestion** (ADR 0009). `GET /api/v1/ingest/:slug/ws` on the API port. A device authenticates with its token (upgrade header or first frame), sends `{"type":"telemetry","ref":…,"messages":[…]}` frames, and gets `{"type":"ack","ref":…}` frames back after the same ingestion core commits. Frames are processed one at a time per connection, so acks arrive in order. The same 3-second sweep pattern closes revoked or non-live connections.
- **Live dashboard push** (ADR 0010). Statement-level triggers in each event DB `NOTIFY cx_changed` when devices, raw telemetry, rejects or alerts change. While a dashboard is open, the API `LISTEN`s on that event DB, debounces for 200 ms, and pushes one shared snapshot to every open dashboard over `GET /api/events/:id/live`. A 5 s tick re-checks sessions and catches lifecycle changes. The map falls back to 2 s polling only while the socket is down.
- **Routing and TLS** (ADR 0011). Traefik sends every host to the API, so a new event needs no route, DNS record or certificate. The API maps `<slug>.<base>` to that event: `/api/v1/telemetry` and `/api/v1/ws` are ingestion, `/` redirects to the dashboard on the app host, and everything else is 404. Traefik terminates TLS with one wildcard certificate (dev: local CA from `scripts/dev-certs.sh`; production: Let's Encrypt DNS-01). MQTTS is a TCP router to the broker's plain port. Only Traefik may set `X-Forwarded-For`.
- **Historical playback** (ADR 0012). The worker records each message's measured position on `telemetry_raw`. Owner-only, read-only, time-limited queries return sampled tracks, the state at a time, alerts by time and annotations. The browser computes positions at the scrubber time and labels them measured, interpolated, last known or stale, on a separate amber-styled tab.
- **Analytics** (ADR 0013). The API queues a run in the event DB. The event's worker computes it only when there's no telemetry backlog, in one read-only snapshot with statement timeouts, and stores one JSON result with methods and limitations. Charts are shared SVG builders (web and PDF).
- **PDF reports** (ADR 0014). Queued like analytics and rendered by the event's worker with pdfkit from a fresh analytics snapshot, sampled tracks, alerts and annotations. Stored in the event DB (latest 5) and served owner-only inline or as a download.
- **Event archive** (ADR 0015). The event's worker streams every file (cursor, then generator, then `yazl`) into a zip stored in 1 MiB chunks in the event DB, on a separate pool beside telemetry processing. The API streams it to the owner for 24 h. The manifest carries SHA-256 per file and completeness checks. Original payload text is stored at ingestion.
- **LoRaWAN** (ADR 0016). The Things Stack or ChirpStack HTTP integrations post uplinks to `/api/v1/lorawan/<kind>` on the event host with an integration token. Adapters map them to telemetry (decoded or Cayenne LPP fields plus `lora_*` metadata), match the device by DevEUI, and use the shared ingestion core.
- **Collaborator roles** (ADR 0017). Every event route resolves the caller's role (owner, administrator, observer from `event_members` by email) through `loadEventFor` and requires view, edit or own. Non-members get 404 and insufficient roles get 403. The live socket re-checks membership.
- **Public events and IP allowlists** (ADR 0018). Owner-chosen public read-only API and page with explicit disclosure. Dashboard CIDRs are checked in `loadEventFor` and on the public API. Ingestion CIDRs are checked at every ingestion entry (REST, WebSocket, MQTT CONNECT and publish, LoRaWAN). MQTT over TLS reaches a PROXY-protocol broker port, so the device's address is known.
- **Platform administration** (ADR 0019). Operators come from `PLATFORM_ADMIN_EMAILS`. `/api/admin/*` serves metadata only: event states and counts, per-event counts and DB sizes, ingestion counters in Redis, health, audit and deletions. Resource usage comes from the orchestrator's read-only `/stats` (token derived from the master key). Settings in `platform_settings` drive registration and creation pauses, maintenance (ingestion continues), capacity and quotas.
- **Status and feedback** (ADR 0020). The API samples service health every minute into `status_samples` and `/api/status` publishes plain availability. Feedback is stored in `feedback`, with diagnostics only from a strict allowlist and only when the user consents.
- **Public demo** (ADR 0021). Each operator-enabled scenario runs as one shared, isolated, public `is_demo` event owned by a system account and ignored by researcher admission. The API's demo manager (Redis lock) creates and rolls them over and feeds deterministic synthetic telemetry through `ingestMessages` every 5 s. Visitors use the read-only `/api/demo/*` and `/demo` pages.
- **Device groups** (ADR 0022). `device_groups` and `device_group_members` in each event DB; rules can target a group or a device (the worker filters); groups flow into map and playback filters, analytics, reports and archives.
- **Event templates** (ADR 0023). Blueprints (schema, groups, geofences, rules, map view) from built-in starters or saved events. They're copied onto new events and applied by an API applier once the event DB exists; the demo uses the same `applyBlueprint`.
- **Installable app** (ADR 0024). Web app manifest, icons, and a service worker that caches only the static shell (never `/api/*`) with an offline page.
- **Teardown.** Revoke access, detach the API, remove the worker, DB container, volume and network, verify each removal with inspect returning 404, purge Redis keys, and write a deletion receipt. Destroyed is terminal: a stale job can't re-provision. Reconciliation removes labelled resources whose event is destroyed or unknown.
- **Isolation.** Each event has its own network (internal, so no internet egress), DB container, credentials and volume. Device tokens are scoped to one event's DB. Every API request checks event ownership on the server.

## Repository

See `AGENTS.md` (code layout). There is one root `package.json` and one app image (`conspectus/app`) used by every Node service, so they share layers (ADR 0005).
