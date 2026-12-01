# ADR 0023: Event templates as blueprints applied after provisioning

Status: accepted (2026-12-01)

## Context
The spec lists event templates as a stretch feature. Researchers repeat similar setups (schema, groups, geofences, alert rules, map view). An event's database only exists once the orchestrator has provisioned it, so a template can't be written at creation time.

## Decision
- **Blueprint** (`packages/shared/src/templates.ts`): schema, groups, geofences (rings), alert rules (optionally targeting a group by name), map centre, time zone, preflight days and expected devices.
  - It never contains devices, telemetry or credentials.
  - Rules targeting a single device are left out, because devices aren't templated.
- **Built-in starters** are derived from the four demo scenarios (no duplicated definitions).
- **User templates:** `event_templates` (control DB, migration `0007`), private to their owner, at most 50.
  - **Save as template** (owner or administrator of an event) snapshots the event DB's current setup.
  - Owners can list and delete their templates.
- **Creating from a template:** `POST /api/events` accepts `templateId`.
  - The blueprint is copied onto the event row (`template_blueprint`, so later template edits or deletions don't change scheduled events), and the map centre and preflight default from it.
  - A small API applier (Redis lock) applies the blueprint once the event is live and records `template_applied_at` and an audit entry. The apply is idempotent by name, so it's safe to retry.
- **Shared code:** the demo manager now uses the same `applyBlueprint`.

## Consequences
- The template's setup appears a few seconds after the event becomes live (preflight), not at scheduling time. The event page shows the template and when it was applied.
