# ADR 0021: Shared, synthetic demo stacks on the genuine pipeline, outside researcher capacity

Status: accepted (2026-12-01)

## Context
§19 asks for:
- a prominent **Launch Live Demo** on the landing page, with preconfigured demonstrations (drone swarm, environmental monitoring, ground robotics, search and rescue)
- live telemetry, maps, geofences, alerts, device statistics, analytics and playback, understandable without registering or hardware
- isolation from researcher environments, using bounded sessions, synthetic data, strict quotas and abuse prevention
- **no** dedicated container stack per anonymous visitor
- genuine backend ingestion, while protecting research capacity and keeping consumption predictable

## Decision
- **One shared stack per enabled scenario, not per visitor.** Each scenario is an ordinary isolated event (own DB, worker, network, volume), owned by the suspended system account `demo@conspectus.invalid`, public read-only, and flagged `is_demo` (control migration `0006`).
  - Researcher admission control **ignores demo events**; the demo has its own budget, set by the operator in admin settings (`demo.enabled`, scenarios: at most 4, default `drones` when enabled).
  - The default is **off**, so a fresh install consumes nothing until the operator opts in.
- **Genuine pipeline:**
  - The API's demo manager (one driver, held by a Redis lock) creates and rolls over each scenario's event (24 h window, replaced 10 minutes before it ends) and sets up schema, devices (random tokens, never revealed), geofences and rules in the event DB.
  - It ingests one message per device every 5 s through the same `ingestMessages` core that REST, MQTT, WebSocket and LoRaWAN use. The event worker then processes positions, geofence and threshold alerts, and analytics (requested every 10 min).
  - Disabling a scenario requests its destruction (normal teardown and receipt).
- **Synthetic, deterministic data:** `packages/shared/src/demo.ts`. Each device's values are a pure function of time (loops, expanding squares, patrol routes, diurnal cycles), so every visitor sees the same continuous story, and the data volume is fixed: at most 8 devices at 0.2 Hz, about 140k messages per scenario per day before rollover.
- **Visitors:**
  - `/demo` lists the scenarios and `/demo/<id>` shows the live map with trails, devices and values (warnings highlighted), alerts, counters, an analytics trend, and **Replay last 30 minutes**, an animated playback using the shared position rules from ADR 0012.
  - The demo API is read-only and rate-limited per IP (shared with the public event API), `noindex`, with no exports, credentials or writes.
  - Sessions are inherently bounded, since visitors hold no server-side state, and it stays available in maintenance mode.

## Consequences
- Each running scenario costs one event stack (about 145 MiB measured for an event DB and worker) plus about one write per second. With the default of one scenario, the 4 GB target fits two research events, the demo and the control plane.
- Everyone sees the same demo; there's no per-visitor interaction that changes data. This is deliberate: no abuse surface.
