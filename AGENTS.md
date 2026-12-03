# AGENTS.md

Rules and commands for anyone (human or AI) working in this repo. The product vision is in `docs/SPEC.md`; owner decisions in its Section 0 override everything else.

## Hard constraints

- **Docker-only.** Every runtime, dependency install, build, migration and test runs in a container. Never install or run Node, npm, Postgres, Redis, etc. on the host. If Docker is down, stop.
- **Lean default stack** (dev host: 8 GB Mac, Docker capped at 4 GB). Heavy tools (Playwright, k6, monitoring) go behind Compose profiles.
- **Cleanup only Conspectus resources**: the `conspectus` Compose project, or resources labelled `io.conspectus.managed=true`. Never run global `docker * prune`.
- **Public repo.** No secrets, tokens, production config, server IPs or research data in commits. `.env` is git-ignored. CI runs gitleaks.
- **Docker socket** is mounted only into `orchestrator` (and the `test` runner, which checks resource removal). The API and the web app never get it.
- **Event config never reaches Docker.** Users can't choose images, commands, mounts, env vars or network modes. Images come from an allowlist in config.
- Never deploy, publish images or packages, run `terraform apply`, force-push `main`, or change repo settings without the owner's go-ahead.
- Scope: see the milestones in `ROADMAP.md`. Use the scope-check rule (spec §0.1) before anything outside the current milestone or bigger than about 3 days.

## Commands

```bash
cp .env.example .env                       # first time only (optional; defaults work for dev)
docker compose up --build -d               # start the stack (app at http://conspectus.localhost:8080)
docker compose ps                          # status
docker compose logs -f api orchestrator    # logs
docker compose run --rm test               # full automated test suite (starts the stack it needs)
docker compose run --rm test npm run test:unit       # unit tests only (no stack needed)
docker compose run --rm test npm run typecheck       # TypeScript checks
docker compose run --rm migrate            # apply control-plane migrations
docker compose run --rm tools npm install <pkg>      # change dependencies (updates package-lock.json)
sh scripts/dev-certs.sh                    # dev CA + wildcard cert for https :8443 and mqtts :8883 via traefik (once; git-ignored)
docker compose --profile e2e run --rm e2e              # browser tests (Playwright; large image, on demand)
docker compose --profile sim run --rm simulator --help   # device simulator
docker compose --profile monitoring up -d              # Prometheus :9090 and Grafana :3030 (loopback; on demand)
sh scripts/security-scan.sh [deps|image|lint]          # npm audit, Trivy image scan + SBOM, lint (results in artifacts/security/)
sh scripts/infra-validate.sh                           # Terraform validate, Ansible syntax check, production compose invariants (offline)
docker compose -f compose.yaml -f tests/compose.runtime.yaml run --rm test   # suite against the production runtime image
sh scripts/bench.sh [workload ...]                     # k6 benchmark suite (profile bench, ~45 min; results in artifacts/bench/)
docker compose run --rm test node scripts/demo-lifecycle.ts up|down <id>   # lifecycle demo
docker compose down                        # stop (keeps volumes)
scripts/cleanup.sh                         # remove ALL Conspectus containers, networks, volumes (labelled only)
```

## Code layout

- `apps/api`: Fastify control-plane API, REST/WebSocket ingestion, embedded MQTT broker (`mqtt.ts`), live push (`live.ts`), host routing (`hosts.ts`), shared `ingest-core.ts`, serves the built web app
- `infrastructure/traefik`: reverse proxy config (dev, plus the production config used by `compose.production.yaml`)
- `infrastructure/terraform`, `infrastructure/ansible`: DigitalOcean infrastructure (plan-only) and host preparation; runbook in DEPLOYMENT.md
- `infrastructure/monitoring`: Prometheus config and alert rules, Grafana provisioning and dashboard (profile `monitoring`)
- `apps/web`: Vite + React SPA (landing page, dashboard, map)
- `services/orchestrator`: lifecycle loop, Docker provisioning and teardown, reconciliation
- `services/event-worker`: per-event processor (normalization, geofence and threshold alerts)
- `services/simulator`: device simulator (self-contained)
- `apps/ios`: iPhone guest app (SwiftUI + `ConspectusKit` package; built with Xcode, not Docker: SPEC §0.15, ADR 0040, its README)
- `packages/shared`: contracts, telemetry schema validation, config, crypto helpers
- `tests/`: integration and lifecycle tests (Vitest, run inside the `test` container)

TypeScript runs directly on Node 24 (type stripping): use `.ts` import extensions and no enums, namespaces or parameter properties. Internal imports use `#shared/...`.

## Workflow

Branch per feature, then a PR with `gh`, then squash-merge once CI is green. Update `PROGRESS.md` before long-running steps. Don't call anything tested unless you ran the test.
