# ADR 0044: Participant location privacy, sharing consistency and attribution after account deletion

Status: accepted (2026-12-07). Amends ADR 0041 (guest location sharing) and ADR 0040 (account deletion). Resolves audit findings CX-01 (#56), CX-05 (#60) and CX-23 (#78).

## Context

- The iPhone consent screen tells a participant: "The organiser and everyone invited to the event can see it." A public event's read-only page showed every non-revoked device, so a participant's phone appeared to anyone with the link (CX-01).
- Opting in created the device in the event database and the share in the control database as two independent steps, with a random device key; stopping marked the share and then revoked the device, swallowing failures. An interruption or a repeated or concurrent request could leave a stray active device or an active share with no device (CX-05).
- Account deletion removed the location_shares row and left the person's email in the event databases' attribution columns of events they worked in (CX-23).

## Decision

**Public pages never show participants' phones** (#56). A device is a participant's phone if a location_shares row names it (past or present) or, as a second marker in the event database, it's a `phone-*` device with the fixed participant description. The public state API leaves out these devices and their alerts, whatever the visibility history, and the disclosure text says so. The team (owner, administrators, observers) still sees them, as the consent screen says.

**Sharing transitions are idempotent and converge** (#60).
- One device per person and event: the key is derived from the event and the person (`phone-` + 10 hex of a SHA-256), or the key they used before. Repeated and concurrent opt-ins converge on it; opting in again reactivates it (device limit still applies).
- Opt-in writes the device first, then the share; opt-out revokes the device first, then stops the share. Either interruption leaves a state `reconcileShares()` repairs: an active share whose device is missing or revoked is stopped, and a phone device without an active share is revoked.
- Reconciliation runs after every transition, when the app reads its sharing state, and every 5 minutes for live events with shares.

**Attribution after account deletion** (#78).
- Records the team keeps stay readable. In every event that still holds data where the person was a member, shared a location or was the owner, these attribution columns change from the email to a stable pseudonym, `Deleted participant <6 hex>` (from the user id; the same person stays one author within an event): annotations, alert acknowledgements, analytics runs, reports and archives requested, map features, enrollment tokens, simulations. Invitations they sent name the pseudonym too.
- Shared-location devices keep their readings (as the app says) and take the pseudonym as their name, since the name was the person's own choice.
- The location_shares row is kept without the person (`user_id` NULL, name = pseudonym): it's what keeps the phone off public pages. Control migration 0016 makes `user_id` nullable (`ON DELETE SET NULL`) and keys rows by (event, device).
- The audit log keeps `user:<id>` as before.

## Consequences

- Reports and archives already generated before the deletion may contain the email until they're replaced or expire (reports: latest 5; archives: 24 hours); new ones use the pseudonym.
- If an event database is unreachable during account deletion, that event keeps the email; the number of unreachable events is recorded in the `account.deleted` audit entry.
- Integration tests: `tests/integration/location.test.ts` covers public and private events, visibility changes, stop and re-share, concurrent opt-ins, both interruption directions, and account deletion with team-readable records.
