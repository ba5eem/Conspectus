# ADR 0006: Path-based event URLs and polling for live updates (M1)

Status: accepted (2026-12-01). Path-based routing is complemented by event subdomains in [ADR 0011](0011-traefik-routing-and-tls.md) (S4). The polling part is superseded by [ADR 0010](0010-live-dashboard-push.md) (S3); polling remains only as the fallback while the live socket is down.

## Decision
For M1, events are addressed by path (`/app/events/<id>`, ingestion at `/api/v1/ingest/<slug>/…`) on a single origin (`conspectus.localhost:8080`). Traefik wildcard subdomain routing (`<slug>.conspectus.localhost`) and TLS move to stretch, alongside production deployment. The live map refreshes device state and alerts by polling every 2 seconds instead of WebSockets.

## Why
Each piece saves a container or a protocol surface at MVP stage. Polling at 2 seconds is enough for one researcher watching tens of devices. Slugs are still validated against the reserved list (`packages/shared/src/config.ts`), so subdomain routing can be added without migrating data.
