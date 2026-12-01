# ADR 0017: Event collaborator roles enforced in one server-side access check

Status: accepted (2026-12-01)

## Context
§9 lists the roles platform administrator, event owner, event administrator, event observer and public observer, and says "Event owners should be able to invite collaborators by email and revoke access at any time". Until now every event route was owner-only (`loadOwnedEvent`). Authorization must be validated by the server, not the frontend.

## Decision
- **Scope of this milestone:** the three per-event roles. Platform administrator belongs with the admin dashboard, and public observer with public read-only events and IP allowlists. Both remain separate stretch items.
- **Data model:** the owner stays `events.owner_id`. Collaborators live in `event_members (event_id, email, role, invited_by, …)` in the control DB (migration `0002`).
  - Access is keyed by **email**, so people can be invited before they have an account: passwordless sign-in with that email grants access.
  - Deleting the row revokes access, and every change is in `audit_log`.
- **Roles:**

  | Capability | Owner | Administrator | Observer |
  |---|---|---|---|
  | Live map, playback, analytics results, alerts, annotations (read), schema and devices (read, no token prefixes), rejected list, reports (download) | ✓ | ✓ | ✓ |
  | Devices, schema, geofences, rules, annotations (write), analytics runs, report generation, raw exports, archives, LoRaWAN integrations | ✓ | ✓ | — |
  | See the team | ✓ | ✓ | — |
  | Invite, change role, revoke; audit log; destroy event | ✓ | — | — |

- **One check:** `loadEventFor(ctx, user, id, need)` in `apps/api/src/access.ts` resolves the caller's role in one query.
  - Every route needs `view`, `edit` or `own`. GETs default to `view` and writes to `edit`; raw exports, archives and integrations are explicitly `edit`.
  - No role at all gives **404**, so nobody learns that an event exists. A role without enough rights gives **403** with the role.
  - The live socket re-checks membership every 5 s, so revoking closes an open dashboard with 4401.
- **Invitation:** an email through the configured mailer (Mailpit in dev) with a link to the event. There's no acceptance step: access applies on sign-in with that address. Re-inviting changes the role. At most 50 collaborators per event.
- **UI:** tabs and controls follow `ev.role` (`canEdit`, `isOwner`). Observers see a notice explaining read-only access. There's a Team tab for owners (invite, role select, remove, audit log) and administrators (read-only list).

## Consequences
- Device ingestion (device tokens, integration tokens) is unaffected by roles.
- Granting by email means whoever controls that mailbox gets access, which matches passwordless authentication as a whole.
- Ownership can't be transferred yet; that would be a later addition (`PATCH owner`) with its own confirmation.
