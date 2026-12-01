# S10 handoff: collaborator roles

Date: 2026-12-01 · Scope: the S10 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Team tab** (owner, administrators):
  - The owner invites by email as **administrator** or **observer** (an invitation email is sent), changes roles in place, and removes people.
  - The owner also sees an **audit log** of invites, role changes, revocations and destroy requests.
  - Administrators see the team read-only.
- **Roles, enforced by the server on every route:**
  - **Owner:** everything.
  - **Administrator:** runs the event (devices, schema, geofences, rules, annotations, analytics, reports, exports, archives, LoRaWAN integrations). Can't manage the team or destroy the event.
  - **Observer:** read-only map, playback, analytics, alerts, annotations and reports. No raw exports or archives, no integrations, and device token prefixes are hidden.
- **Dashboard and UI:** shared events appear in the collaborator's dashboard with their role. The UI hides what a role can't do and shows observers a notice.
- **Immediate changes:** a role change applies on the next request, and removing someone closes their open live dashboard within 5 s.
- **Errors:** strangers get 404 (no existence leak); members without the right role get 403.

## Tests

- `tests/integration/collaborators.test.ts`: 5 tests covering the invitation email via Mailpit, shared listing with roles, the full observer allow/deny matrix (17 denied actions), administrator rights and limits, invite validation, role changes, re-invite, revocation closing the live socket, the audit trail, and 404s for strangers.
- Playwright: an observer's read-only dashboard (no Settings, Team or geofence drawing; no raw exports).

## Decision

[ADR 0017](adr/0017-collaborator-roles.md).

## Not in this milestone

- Platform administrator (with the admin dashboard).
- Public observer, public events and IP allowlists (separate stretch items).
- Ownership transfer.
