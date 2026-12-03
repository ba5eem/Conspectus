# ADR 0029: Researcher simulator and setup screens

**Status:** accepted (S23, 2026-12-02)

## Context

SPEC §19 requires researchers to run simulations from their dashboard (no terminal or Docker), through the real ingestion pipeline, under normal quotas, clearly flagged, with deterministic seeds. §8, §11, §12 and §13 add a guided creation wizard, a schema editor covering every field option, schema-driven device panels, a live telemetry inspector and an Overview.

## Decisions

- **One deterministic generator** (`services/simulator/src/scenarios.ts`, self-contained) for the CLI and the platform. Every output is a pure function of (config, seed, device, step), including offline windows, duplicates and invalid messages, so runs are reproducible and a restarted runner can regenerate buffered data. Random movement is a sum of sinusoids (O(1) per step) rather than an accumulated walk, which would cost O(steps) per message.
- **Runner in the API, state in the event DB.** A 1 s loop (Redis lock, single active runner) drives simulations listed in a Redis set, calling `ingestMessages()`: the same validation, idempotency, rate limits and storage as any device (protocol label `sim`; *not* exempt like the public demo). Each device has a cursor; an offline device falls behind and catches up with its buffered steps when it comes back, so data arrives late exactly as from a real buffering device. Pause and stop deliver outstanding buffers first. Alternatives rejected: a simulator container per event (heavier, needs credentials and networking for little gain), and the event worker (it has no path to the API's ingestion core).
- **Simulated devices** are created with an unusable credential (`token_prefix = 'simulated'`), count against the 100-device cap under the same lock, and are flagged in the API, map, inspector, archive (`devices.csv` `simulated`) and UI. Removing a simulation's devices revokes them; their data stays, flagged.
- **Wizard** = steps over the existing endpoints. Additions: `GET /api/events/capacity-check` (same rules as admission, nothing reserved) and an optional `schema` on `POST /api/events`, stored in the existing post-provisioning blueprint. Visibility and invitations are applied right after creation.
- **Inspector and device history** are bounded read queries (latest 40 accepted, 20 rejected, mean interval from the last 20 messages; series sampled to ≤ 300 points with a 5 s read-only timeout).
- **Template location consent is enforced by the server** (§18): saving geofences and the map centre needs `includeLocations` and `locationConsent`; otherwise they're stripped. Two built-in templates were added (GPS tracking, weather stations).

## Consequences

The API process carries simulation load (light: ≤ 100 devices at ≥ 1 s per event) and is measured in S27. Tests: `integration/simulations.test.ts` (4), `integration/setup.test.ts` (5), `unit/scenarios.test.ts` (4), Playwright wizard and simulator flows.
