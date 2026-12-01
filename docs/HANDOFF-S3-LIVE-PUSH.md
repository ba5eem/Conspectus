# S3 handoff: live dashboard push

Date: 2026-12-01 · Scope: the S3 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **The map tab now updates by push.** A new message, a worker-processed position, an alert or a newly registered device shows up within about 200–400 ms instead of on the next 2 s poll. The sidebar shows **Live: updates pushed** (green), or **Reconnecting: refreshing every 2 s** (amber) while the socket is down. Polling only runs in that fallback state.
- **Endpoint:** `GET /api/events/<id>/live` (WebSocket, server → client only):
  - `{"type":"snapshot","state":{…},"alerts":[…],"at":"…"}`, where `state` is exactly `GET /api/events/<id>/state` and `alerts` is exactly `GET /api/events/<id>/alerts`.
  - Sent when the socket opens and whenever something changes. Bursts are coalesced (200 ms), and a 5 s tick re-sends only if the snapshot changed.
- **Who can connect:** only the signed-in owner of a live event, from our own origin. Refusals happen before the upgrade:

  | Status | Reason |
  |---|---|
  | 401 | not signed in |
  | 403 | foreign `Origin` |
  | 404 | someone else's or unknown event |
  | 409 | event not live |
  | 429 | more than 20 dashboards on the event, or 200 in total |

- **Closes:**

  | Code | Meaning | Client behaviour |
  |---|---|---|
  | 4401 | session ended (logout or expiry), checked every 5 s | stops reconnecting |
  | 4409 | event left the live states (post-event teardown or destroy), within 5 s | stops reconnecting |
  | 1001 | API shutting down | reconnects with backoff (1–15 s) |

- **How changes are detected:** event-DB migration `0002_live_notify.sql` adds statement-level triggers that `NOTIFY cx_changed`. The API `LISTEN`s only while a dashboard for that event is open. Nothing new crosses the event's network boundary.

## Tests

6 new tests in `tests/integration/live.test.ts`. The Playwright map test now requires live mode and asserts **zero** `/state` or `/alerts` requests while the update arrives. Full suite: 74/74; Playwright: 3/3. Traceability: `docs/TRACEABILITY.md` § S3.

## Decision

[ADR 0010](adr/0010-live-dashboard-push.md): Postgres NOTIFY inside each event DB, a per-event LISTEN in the API, and debounced full snapshots. Redis pub/sub from the worker was rejected because it would break isolation. Supersedes the polling part of ADR 0006.

## Limitations

- Lifecycle changes made in the control DB (destroy, end of event) reach open sockets on the 5 s tick, not instantly. The page's own event refresh (every 4 s) shows state changes as before.
- Events that were already running before this change get the triggers when their worker restarts and runs migrations. Until then their dashboards still update every 5 s through the tick.
- Only the map tab is live. The Devices, Alerts & rules and Data tabs load on open, as before. The selected device's recent messages are re-fetched whenever the accepted count changes.
- Snapshots are full state, which is fine for tens of devices. Hundreds of devices would call for deltas.
- No load test of many concurrent dashboards (the k6 suite is a separate stretch item).
