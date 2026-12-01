# S12 handoff: platform administrator and admin dashboard

Date: 2026-12-01 · Part 2 of "public and admin" · Verified locally and in CI.

## What works

- **Operators:** listed in `PLATFORM_ADMIN_EMAILS` (dev default `platform-admin@example.test`). They sign in normally and get an **Admin** link. `/api/admin/*` is 404 for everyone else.
- **Overview:**
  - Live, scheduled, awaiting-destruction and failed event counts; capacity in use against the limit.
  - Devices registered and reporting in the last 5 minutes; persistent MQTT and WebSocket connections.
  - Telemetry backlog, queued jobs, and database storage.
  - Accepted messages per minute for the last hour, a health check of the database, Redis and orchestrator, and recent deletions with verified-step counts.
- **Events:** every event with owner, team size, state, window, devices, backlog, DB size and last error, plus the actions:
  - **Retry provisioning** for failed events still inside their window
  - **Retry destruction** for stuck teardowns
  - **Remove…** with a reason that's emailed to the owner; the normal deletion receipt applies
- **Resources:**
  - CPU, memory, disk (VM), and network in and out, with memory by container (chart) and per-container CPU, memory, limit and network.
  - Volume sizes, collected in the background.
  - Everything comes from the orchestrator's read-only, token-protected stats endpoint.
- **Accounts:** search, then suspend with a reason (sessions end at once; sign-in gets a suspension notice, never a code) or unsuspend. Operators can't be suspended.
- **Settings:** pause registrations (new emails get a notice; invited collaborators still join), pause event creation, maintenance mode with a message, global concurrent-event override, and per-owner event quota.
- **Maintenance mode:** researcher dashboards return 503 and show a banner. Sign-in, the admin area, public pages and **device ingestion keep working**.
- **Audit log:** every operator action and settings change (with before and after values), filterable.

## Tests

- `tests/integration/admin.test.ts`: 9 tests covering invisibility to non-operators, an overview without payloads, resources limited to Conspectus containers with a token-protected stats endpoint, settings (creation pause, quota, capacity, validation, audit), maintenance scope, paused registrations with a notice email, suspend and unsuspend, retry provisioning, retry-destruction guard, and removal with an owner email. A regression test checks that settings are stored as typed JSON.
- Playwright: the admin dashboard's overview, resources, settings and audit log.

## Fixed during this work

- Settings were first stored as double-encoded JSON strings, so `false` read as true and the capacity override couldn't be cleared. Fixed, with a regression test.
- `docker system df` can take more than 30 s on a host with many images, so it now runs in the background and never blocks the Resources view.

## Decision

[ADR 0019](adr/0019-platform-administration.md), including the difference between application privacy controls and server operators' infrastructure access.

## Limitations

- There's no metrics history (Prometheus and Grafana are a separate stretch item).
- Operators are configured by environment, not managed in the UI.
- Feedback and bug reports arrive with S13.
