# ADR 0007: Measurements confirm dedicated per-event containers

Status: accepted (2026-12-01)

## Context
Spec §0.2 allows a shared-PostGIS fallback if two dedicated-container events can't fit beside the control plane on the 2 vCPU / 4 GB server.

## Measurements (local Mac, see TESTING.md)
- Per event: PostGIS container about 112 MiB (limit 192 MiB) plus worker about 30 MiB (limit 128 MiB).
- Control plane under test load: about 270 MiB.
- Measured total with 2 events: about 560 MiB. Worst case at the configured limits: about 1.5 GiB.

## Decision
Keep the preferred architecture: a dedicated PostGIS container, worker, network, volume and credentials per event. No fallback is needed. Re-measure on the production VM (amd64) before launch.
