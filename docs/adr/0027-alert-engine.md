# ADR 0027: Alert engine

**Status:** accepted (S21, 2026-12-02). Extends the threshold rules and geofence crossings of M1 and S15; nothing existing was replaced.

## Context

SPEC §14 asks for offline, dwell, proximity and custom-field rules, severity, cooldowns, persistence, acknowledgement, resolution and enable/disable, and requires that delayed telemetry not create misleading current warnings. The audit found that only numeric thresholds and polygon enter/exit existed, `active` couldn't be toggled (D5), late-but-in-order data raised current alerts (D6), and online status was a fixed 5 minutes (D7).

## Decisions

- **One rule table, five kinds** (`threshold`, `condition`, `offline`, `dwell`, `proximity`), evaluated by the event's own worker, as before. Rules are data: comparison operators, values, durations and distances. There is no user code.
- **One state machine for every kind** (`services/event-worker/src/rules.ts`): the condition must hold for `persistence_seconds` of *measured* time; at most one alert per `cooldown_seconds` per device; when the condition clears, the open alert is resolved (`condition_cleared`). Alert status: `open → acknowledged → resolved`. Geofence crossings stay point events (informational, open until acknowledged).
- **Delayed data is history, not news.** If a message is received more than `max(120 s, 3 × expected interval)` after it was measured, any alert it causes is stored with `historical = true` and is already resolved (`resolution = historical`). If the condition is still true when current data arrives, a current alert is raised then. Out-of-order data still never evaluates rules (as before). Proximity skips delayed messages entirely, because it compares against other devices' *current* positions.
- **Offline is judged by receipt time** on a 5 s worker timer, since no message arrives to trigger it. Devices that never reported count from registration.
- **Proximity uses PostGIS `ST_DWithin` on geography** with a GiST expression index on `device_state`, checked only for the moving device against the latest positions. That's one indexed query per message for devices with a proximity rule, not all-pairs comparisons.
- **Expected reporting interval** per event (S20 column) and per device (new): online means a report within `max(60 s, 3 × interval)`; 5 minutes when unset.
- **Disabling or deleting a rule** resolves its open alerts (`rule_removed`) and resets its state, so re-enabling starts clean.
- Notifications remain in-app only (§14, §29).

## Consequences

Public and demo APIs keep exposing only kind, device, time and message for alerts. Analytics, reports and the archive keep reading `alerts` (the new columns are additive). Tests: `tests/integration/alerts.test.ts`, with every expected value derived by hand from the message timeline.
