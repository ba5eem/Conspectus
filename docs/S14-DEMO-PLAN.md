# S14 public demo: plan (not started in code)

Agreed scope: last of the four "public and admin" PRs (spec "Public interactive demo").

- **Control migration `0006`:** `events.is_demo` and `events.demo_scenario`. Researcher admission excludes demo events. A separate demo budget is set in the platform setting `demo: { enabled, scenarios[] }` (default off, at most 4).
- **`packages/shared/src/demo.ts`:** four synthetic scenarios (drone swarm, environmental monitoring, ground robots, search and rescue). Each has a center, schema, geofences, rules, a device count of 8 or fewer, and a deterministic time-based generator.
- **API `DemoManager`** (Redis lock, 5 s tick), for each enabled scenario:
  - create a public demo event owned by a system demo user, slug `demo-<scenario>-<short>`, 24 h window, 30 s preflight
  - once it's live, set up the schema, devices, geofences and rules in the event DB
  - ingest one message per device every 5 s through `ingestMessages` (the genuine pipeline)
  - queue an analytics run every 10 min
  - roll over to a new event before the current one ends; destroy events of disabled scenarios
- **Public read-only API `/api/demo`:** scenario list, then per scenario: meta, state, tracks (30 min, sampled) and the latest analytics. Rate-limited like `/api/public`.
- **UI:** a "Launch live demo" button on the landing page; `/demo` scenario cards; a `/demo/<scenario>` viewer with map, trails, replay, alerts, device table and analytics tiles; a "synthetic data" banner.
- **Tests:** enable demo with drones, then check provisioning, anonymous viewer data, no tokens, researcher capacity unaffected, and that disabling destroys the demo event. Add a Playwright demo flow, ADR 0021 and a handoff.
