# 0036. Security hardening: dependency triage, scans, runtime image and the Docker socket

- Status: accepted
- Date: 2026-12-03
- Milestone: S28 (GAP-ANALYSIS 3.5, 3.6)

## Context

The S22 audit found 12 npm advisories (5 moderate, 5 high, 2 critical). CI ran only gitleaks. There was no threat model, no adversarial test suite, no SBOM, and the app image used for production would have carried every development dependency. The orchestrator mounts the Docker socket, which is root-equivalent on the host.

## Decisions

### 1. Dependency triage: upgrade, don't suppress

Every advisory had a fixed version, so all were upgraded rather than ignored (`npm audit`: 12 → 0).

| Package | From → to | Exposure before | Notes |
|---|---|---|---|
| `@fastify/static` | 8 → 11 | Production (serves the web app): path traversal and route-guard advisories | `setHeaders` now receives a Fastify reply (`res.header`). |
| `nodemailer` | 6 → 10 | Production (sign-in codes, notifications): SMTP and header injection, addressparser DoS | Recipients are always our own validated emails; API unchanged for our use. |
| `zod` | 3 → 4 | Production (all request validation): memory exhaustion on oversized collections | `parseBody` typed with `z.output<S>`; no `.partial()` + `.default()` combinations whose v4 behaviour changed. |
| `dockerode` | 4 → 5 (`uuid`) | Orchestrator only; `uuid` buffer bug not reachable | |
| `postgres` | 3.4 → 4 | Production: no advisory, but fixes the 3.4.10 teardown crash seen in S27 | |
| `vitest` | 3 → 5 (`tinypool`, `@vitest/mocker`) | Development only (critical) | |
| `@playwright/test` | 1.52 → 1.65.2 | Development only; browsers come from the pinned base image, so the download advisory was not reachable | e2e base image `mcr.microsoft.com/playwright:v1.65.2-noble`. |

### 2. Production runtime image

New Dockerfile target `runtime`: `npm ci --omit=dev`, only `apps/api`, `packages`, `services` and the built web app. The `app` target (tests, tooling) is unchanged and stays the development image. The production compose file (S29) uses `runtime`, so Vitest, Vite, TypeScript and Playwright never ship.

### 3. Scans run in containers and start non-blocking

`scripts/security-scan.sh` (all containerized, results in `artifacts/security/`):

- `npm audit` for everything, and `--omit=dev --audit-level=high` as the gate for production dependencies.
- Trivy 0.77.0 on the `runtime` image, **scanned from a `docker save` tarball** so the scanner never gets the Docker socket; HIGH/CRITICAL, fixed-only.
- A CycloneDX SBOM of the runtime image (Trivy, one scanner image instead of Trivy + Syft).
- Trivy misconfiguration and secret scan of the repository (Dockerfiles, compose, Terraform from S29).
- Lint: hadolint (Dockerfiles), shellcheck (scripts), `docker compose config` (dev and production). ESLint was not added: TypeScript strict type checking already gates CI, and adding a JavaScript linter now would mean hundreds of style findings with no security value; revisit later.

CI runs the script with `STRICT=0` (report only) and uploads nothing; the owner can make it blocking by removing `STRICT=0`. *Superseded for releases by ADR 0043: CI now runs a blocking release gate.* Scanner images are pinned by version; pinning by digest is on the S29 launch checklist.

### 4. Docker socket: no off-the-shelf socket proxy (for now)

Options evaluated for the orchestrator's access to Docker:

| Option | What it limits | Verdict |
|---|---|---|
| Raw socket (current) | Nothing at the Docker layer; the orchestrator's code is the only guard (allowlisted images, fixed specs, no user input in options) | Keep, with the mitigations below |
| Generic socket proxy (e.g. HAProxy-based, per-API-section on/off) | Whole endpoint classes (exec, build, swarm, plugins, secrets) | Rejected: the orchestrator needs `POST /containers/create`, and a section filter can't inspect the create body. A compromised orchestrator could still create a privileged container with the host root mounted, so it adds an extra service and memory for little real protection. |
| Validating proxy (our own, checks create bodies against the spec allowlist) | Privileged, host mounts, host network, capabilities, images | Credible but a new security-critical component (~2–3 days with tests). Deferred: recorded as a post-launch option. |
| Docker authorization plugin (OPA) | Same as above, at the daemon | Needs daemon configuration on the host; reconsider at S29 if the host setup allows. |
| Rootless Docker on the host | Socket compromise ≠ host root | Best structural fix; affects networking and cgroup limits. Evaluate on the real Azure VM (needs the owner's VM). |

Mitigations kept in place: only the orchestrator (and the dev-only `test` runner) mounts the socket; the orchestrator has no published ports and no ingress from the internet; its stats endpoint requires a token; it runs read-only with all capabilities dropped; event containers are created only from `specs.ts` (unit-tested). The `test` service never runs in production (S29 compose excludes it).

### 5. Image hardening from the first Trivy run

The first scan of the runtime image found 24 HIGH/CRITICAL fixable findings: 7 in Alpine packages (busybox, OpenSSL) newer than the base image, and 17 in the `tar` package bundled inside npm. Fixes: `apk upgrade` in the base stage, and npm, npx and corepack removed from the runtime image (nothing runs them; health checks use busybox `wget`). Result: 0 HIGH/CRITICAL. The repository config scan reports one HIGH (DS-0002, no `USER` in the PostGIS Dockerfile); accepted, because the official postgres entrypoint drops to the `postgres` user before starting the server, and event databases run with a minimal capability set.

### 6. Fixes found by the adversarial suite and the review

- **Deeply nested JSON crashed ingestion (500).** A payload nested ~20 000 levels deep passed the JSON parser and then overflowed the stack while being serialized for the rejected-messages table. Messages nested more than 32 levels are now refused per message with a clear error (`MAX_PAYLOAD_DEPTH`, checked iteratively), and `storeRejected` never stores such a body (all protocols' envelope errors go through it).
- CSV exports: a cell like `-2+3` began with a digit after the minus sign and was exempted from formula neutralization, but spreadsheets evaluate it. Only plain numbers are exempt now.

## Consequences

- `npm audit` is 0 at the time of writing; new advisories will appear and are reported by the scan.
- The production image is smaller and carries fewer packages to patch.
- The Docker socket remains the largest single risk; it is documented in `docs/THREAT-MODEL.md` §7.
