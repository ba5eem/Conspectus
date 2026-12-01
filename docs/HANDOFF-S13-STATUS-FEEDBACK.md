# S13 handoff: status page and feedback

Date: 2026-12-01 · Part 3 of "public and admin" · Verified locally and in CI.

## What works

- **`/status`** (public, linked from the landing page and the app header):
  - An overall state: operational, degraded, maintenance or outage.
  - Five services with their current state, 24 hourly bars and 24-hour uptime.
  - The operator's status notice and any maintenance message.
  - No internal details.
- **Feedback button** in the app header:
  - Choose bug, feature request, "hard to use" or other, and write a message (with a reminder not to paste research data or secrets).
  - Optionally include diagnostics, shown in full before sending.
  - Operators get an email for bug reports.
- **Admin → Feedback:**
  - New items come first, with filters by status and kind.
  - Each item can get a status (new, triaged, planned, resolved, won't fix), a category and a note.
  - Consented diagnostics are viewable, and every change is audited.
- **Admin → Settings:** a status page notice (information, degraded, outage).

## Tests

- `tests/integration/status-feedback.test.ts`: 4 tests:
  - status from real samples with no infrastructure details
  - notice and maintenance reflected publicly
  - feedback kinds, unauthenticated refusal, the strict diagnostics allowlist, path stripping, validation, operator email
  - operator triage (status, category, note, resolved time), non-operators refused, audit
- Playwright: the anonymous status page and the feedback dialog with diagnostics preview.

## Fixed during this work

- The status sampler's array insert failed on Postgres type coercion; it now uses `jsonb_to_recordset`.
- The status cache age now counts from when data was read.
- The first sample after startup waits 20 s, so restarts don't record false outages.

## Decision

[ADR 0020](adr/0020-status-page-and-feedback.md).

## Limitations

- The status page measures Conspectus from inside, so a full outage takes the page down too. Use external monitoring in production.
- Users can't see their past feedback yet.
