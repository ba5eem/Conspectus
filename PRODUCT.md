# Conspectus: Product

**Observe. Analyze. Discover.**

Conspectus gives researchers a temporary, isolated "common operating picture" for IoT field experiments. A researcher books an event, and the platform provisions a dedicated, containerized environment for it. The researcher defines their own telemetry schema, registers devices, watches them live on a map with geofence and threshold alerts, and exports the raw research data. When the event expires, the environment is destroyed and a deletion receipt is issued.

## Who it's for

Academic and independent researchers running short field experiments (drones, sensor buoys, wildlife trackers, vehicles), typically a few days to a few weeks with tens to hundreds of devices. Expected load is low, about one researcher per month.

## Core promises

1. **Isolation.** Every event gets its own database container, worker, network, volume and credentials. Events can't see each other's data.
2. **Your schema, not ours.** Researchers define key-value telemetry fields, map latitude and longitude semantically, and keep the original payloads.
3. **Reliable ingestion.** An acknowledgement means the data is durably stored. Duplicates, retries, out-of-order and batched uploads are handled.
4. **Ephemeral by design.** Events have an explicit lifecycle (draft, scheduled, provisioning, preflight, active, post-event, destroying, destroyed). Data is deleted at expiry, with a receipt that reports what was actually removed.
5. **Self-hostable.** The whole platform runs in Docker on one small VM. No managed cloud services are required.

## Docker-only principle

All platform services, builds, migrations and tests run inside containers. A host needs only Docker and Git. See ADR 0001.

## Scope

M0 and M1 (MVP) are defined in `ROADMAP.md`. Everything else in `docs/SPEC.md` is the long-term vision.
