# S15 handoff: device groups

Date: 2026-12-01 · Part 1 of "researcher features" (groups, templates, installable app) · Verified locally and in CI.

## What works

- **Devices tab → Groups:** add groups, pick colours, set members with checkboxes, delete. CSV upload accepts a `group` column (`Red team;Night shift`), and the device list shows each device's groups.
- **Map:** group filter chips, and markers coloured by group.
- **Playback:** group chips filter the devices.
- **Alerts & rules:** each rule applies to all devices, one group, or one device, and the rule list shows its target.
- **Analytics:** a group comparison table (devices, messages, mean availability, distance, outliers, field means).
- **PDF report:** a "Device groups" table.
- **Archive:** `device-groups.json` and a `groups` column in `devices.csv`.

## Tests

- `tests/integration/groups.test.ts`: 5 tests covering CSV grouping, CRUD and validation, group- and device-targeted rules (non-targets stay silent), analytics aggregates, observer read-only access, and the cascade when a group is deleted.
- Playwright: create a group in the UI, set members, filter the map.

## Decision

[ADR 0022](adr/0022-device-groups.md).

## Limitations

- Group-level geofence rules (enter or exit for one group only) aren't separate yet; geofence alerts still apply to every device.
- There are no group-level charts beyond the comparison table.
