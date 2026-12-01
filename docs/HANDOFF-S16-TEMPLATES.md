# S16 handoff: event templates

Date: 2026-12-01 · Part 2 of "researcher features" · Verified locally and in CI.

## What works

- **New event form → Start from a template:** four starter templates (drone swarm, environmental monitoring, ground robotics, search and rescue) plus your own. Picking one prefills the map view, time zone, preflight and device count, and shows what's included.
- **Applied automatically:** the template's schema, groups, geofences and alert rules are applied as soon as the event's environment is ready.
- **Schema tab → Save as template** (owners and administrators): saves the current schema, groups, geofences, group or all-device rules, and map view. Devices, data and credentials are never included.
- **Dashboard → Your templates:** list and delete your own templates. They're private to you.

## Tests

- `tests/integration/templates.test.ts`: 4 tests covering the built-ins, applying a starter after provisioning, saving and recreating with groups and group rules (device rules excluded), privacy, unknown IDs, and deletion.
- Playwright: picking a starter template prefills the form.

## Decision

[ADR 0023](adr/0023-event-templates.md).

## Limitations

- Templates can't be edited in place: save again under a new name.
- Templates can't be shared between accounts yet.
