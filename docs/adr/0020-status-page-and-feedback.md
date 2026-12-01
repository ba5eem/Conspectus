# ADR 0020: Self-measured public status page; consented, field-limited beta feedback

Status: accepted (2026-12-01)

## Context
- §21 asks for a public status page that reports service availability without exposing internal infrastructure details.
- §24 asks for an integrated beta feedback mechanism: bugs, feature requests and usability problems, with optional diagnostics behind consent and preview. Nothing private may be attached automatically. Operators should be able to review, categorize and track resolution.

## Decision
- **Status:**
  - The API probes each user-facing service every minute: the dashboard and API (control DB and Redis), device ingestion, the MQTT broker (TCP to its listener), event provisioning (orchestrator health) and sign-in email (SMTP verify).
  - It records `status_samples` and keeps 90 days. The first sample waits 20 s after start, so restarts don't record false outages.
  - `GET /api/status` (public, 15 s cache) returns plain service names, current state, a 24-hour hourly history, 24-hour uptime, the maintenance message and an operator **status notice** (info, degraded or outage, set in the admin settings).
  - It never includes hostnames, addresses, versions or error text. The page at `/status` is linked from the landing page and the app header.
- **Feedback:**
  - Signed-in users submit `bug`, `feature`, `usability` or `other` (3–4000 characters, 10 per hour) from a header dialog.
  - Diagnostics are **opt-in**: a checkbox reveals the exact JSON that will be sent (browser, viewport, time zone, language, path, time, up to 5 recent script errors).
  - The server accepts **only** these fields (strict schema; anything else is a 400) and strips query strings and fragments from paths, so no research data, tokens or telemetry can be attached.
  - Bug reports email the operators.
  - Operators review in the admin dashboard (status, category, note; resolved time recorded; changes audited). Overview tiles count new feedback.
- Both `/api/status` and `/api/feedback` keep working in maintenance mode.

## Consequences
- **Self-measurement:** if the whole service is down, the status page is too, and it says so. External monitoring (uptime checks, Prometheus) is still recommended for production.
- **Status cache:** the 15 s public cache means status changes appear within 15 s.
