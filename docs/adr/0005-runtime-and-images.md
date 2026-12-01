# ADR 0005: Node 24 type stripping, one app image, own PostGIS image

Status: accepted (2026-12-01)

## Decision
- **Node 24 LTS** runs TypeScript directly with built-in type stripping, so there's no transpile step or `tsx`. `tsc --noEmit` (with `erasableSyntaxOnly`) runs as a check in CI.
- **One root `package.json`** and lockfile. Internal modules are imported through `package.json#imports` (`#shared/*`). The simulator folder is self-contained apart from that import alias.
- **One app image** (`conspectus/app`, `node:24-alpine`) runs api, orchestrator, event-worker, simulator, migrate and test with different commands. One set of layers on disk.
- **Own PostGIS image** (`conspectus/postgis`, from `postgres:17-bookworm` plus PGDG `postgresql-17-postgis-3`), because upstream `postgis/postgis` publishes only amd64. It's multi-arch, so there's no emulation on Apple Silicon, and the same image serves the control DB and event DBs.

## Consequences
The app image includes dev dependencies (Vite, TypeScript, Vitest). A slimmer production stage that drops dev dependencies is a later optimization, tracked in ROADMAP (stretch: production deployment).
