# ADR 0010: Live dashboard push over WebSocket, driven by event-DB NOTIFY

Status: accepted (2026-12-01). Supersedes the polling part of ADR 0006.

## Context
The map polled `GET /state` and `GET /alerts` every 2 s per open tab (ADR 0006). The spec names WebSockets for real-time updates (§5) and asks for tests that one event's WebSocket channels can't be reached from another (§9). The event worker sits on an internal network with only its own DB, so it can't publish to Redis or call the API.

## Decision
- **Change signal from the event DB itself.** Migration `0002_live_notify.sql` adds statement-level triggers on `devices`, `telemetry_raw`, `telemetry_rejected` and `alerts` that call `pg_notify('cx_changed', <table>)`.
  - Postgres folds identical notifications within one transaction, so a 500-message batch or a worker batch produces one notification.
  - No application code had to change to emit it, and nothing crosses the event's isolation boundary: the API already holds a pool to each live event DB.
- **One channel per event in the API.** The first dashboard to open `GET /api/events/:id/live` makes the API `LISTEN cx_changed` on that event's DB. Notifications are debounced (200 ms), and one snapshot (`{"type":"snapshot","state","alerts","at"}`, the same shapes as the REST endpoints) is computed and sent to every open dashboard of that event. The last one to close drops the LISTEN.
- **5 s tick.** It re-checks each subscriber's session and event ownership, closing with 4401 on logout or expiry. It also recomputes the snapshot and sends it only if it changed, which covers device online flags ageing and missed notifications. An event leaving the live states closes its channel with 4409.
- **Auth:** the owner's session cookie, verified before the upgrade (401, 404 for others' events, 409 if not live). The `Origin` must be our own site (the public base URL or the request's Host), otherwise 403. That defends against cross-site WebSocket hijacking. Limits: 20 dashboards per event, 200 total (429).
- **Client:** `useLiveState` connects on the map tab and polls every 2 s only while the socket is down. It reconnects with 1–15 s backoff and stops on 4401 or 4409. The sidebar shows "Live" or "Reconnecting".

## Alternatives rejected
- **Redis pub/sub from the worker:** gives the worker network access to the shared control plane, which breaks isolation.
- **Polling the DB from the API per channel:** what we had, just moved server-side.
- **Server-Sent Events:** simpler, but the stack already ships `@fastify/websocket` (ADR 0009), and the spec names WebSockets.
- **Deltas instead of snapshots:** smaller frames, but needs ordering and resync logic. A snapshot is a few kB at tens of devices.

## Consequences
- Change-to-screen latency drops from up to 2 s to about 200–400 ms (measured under 1.5 s end to end in tests, including worker processing). Idle dashboards cost almost nothing: a snapshot is sent only on change or a changed tick.
- Event lifecycle changes in the control DB (destroy, post-event) reach the socket within the 5 s tick, not instantly.
- Each event DB with an open dashboard uses one extra connection for LISTEN (worker 2, API pool ≤ 4, LISTEN 1, out of `max_connections` 20).
- Existing events pick up the triggers when their worker next runs migrations (on restart). New events get them at provisioning.
