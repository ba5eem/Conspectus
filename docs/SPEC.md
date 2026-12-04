# CONSPECTUS — Specification

## 0. Owner Decisions and Amendments (read first)

This section records decisions made by the product owner after the original specification was written. **Where this section conflicts with any later section, this section wins.** Later sections remain the long-term product vision; this section defines what to build now and how to work.

### 0.1 Milestones and scope control

The full specification is a multi-month product. Work is delivered in milestones. Do not start a later milestone's features until the current milestone's acceptance criteria are met and validated.

**M0 — Docker foundation** (Section 28, Phase 0). Monorepo, persistent docs, Compose stack, PostGIS, Redis, Mailpit, containerized install/migrate/test commands, CI skeleton, clean startup and shutdown verified.

**M1 — MVP (target: about 4 weeks).** A researcher can, end to end:

1. Sign in with a passwordless email code (Mailpit locally).
2. Create and schedule an event (admission control: maximum 2 overlapping events, configurable).
3. Have the orchestrator provision a real isolated event stack (dedicated PostGIS container, worker, network, volume, credentials).
4. Define a custom telemetry schema, including semantic mapping of latitude and longitude.
5. Register devices manually and by CSV, with per-device credentials and revocation.
6. Ingest telemetry over HTTPS REST with durable acknowledgement, idempotency, duplicate handling, out-of-order handling and batch upload.
7. See devices live on a MapLibre map (OpenFreeMap), with a device detail panel.
8. Create at least one geofence (polygon) and get in-app enter and exit alerts, plus one threshold alert on a telemetry field.
9. Export raw JSONL (original payloads plus metadata envelope) and CSV.
10. Have the event destroyed manually and automatically at expiration, with verified removal of its containers, network, volume and database, and a deletion receipt.
11. Drive all of the above with the containerized simulator through the real ingestion pipeline.
12. Visit a basic branded landing page.
13. Rely on automated tests for all of the above, including a cross-event isolation test and a full lifecycle test that verifies Docker resource creation and removal.
14. Read measured numbers for per-event memory overhead, provisioning time and teardown time, recorded in TESTING.md.

After M1 is complete, **stop**, write the Section 31 handoff scoped to M1, and ask which stretch milestone to do next. This overrides the instructions in Sections 3, 28 and 31 to continue automatically through all phases.

**Stretch (not in M1; order to be chosen by the owner):** MQTT and WebSocket ingestion; LoRaWAN gateway adapters; historical playback; analytics; PDF reports; GeoJSON and Parquet exports and the full archive (Excel removed, §0.13); event templates; public interactive demo; PWA; admin dashboard; status page; feedback; IP allowlists; collaborator roles beyond owner; Prometheus and Grafana; full k6 benchmark suite; Terraform; Ansible; production deployment.

**Scope-check rule.** Before starting any work that is outside the current milestone, or that you estimate at more than about 3 days of work or a large share of the remaining usage budget, stop and ask the owner in this form:

> Scope check: <feature>. Estimate: <time/effort>. Why it's large: <one line>. Recommendation: <do now / move to stretch>. Agree? (y/n)

Do not use this rule for routine engineering decisions. Make those yourself.

### 0.2 Event isolation and capacity

- The preferred architecture (Section 2) is confirmed: a dedicated PostGIS container per event, plus a dedicated worker, network, volume and credentials.
- Target capacity on the 2 vCPU / 4 GB production server: **2 concurrent events**. Expected real usage is very low (about one researcher per month). The server can be upgraded later; do not optimize for scale beyond this.
- Tune event databases small (for example `shared_buffers` 32–64 MB, low `max_connections`, small `work_mem`) and measure.
- If measurements show that 2 dedicated-container events cannot fit alongside the control plane, an approved fallback is: dedicated database and dedicated role per event inside one shared PostGIS container, still with a dedicated worker, volume, credentials and verified deletion. Record the measurements and the decision in an ADR.

### 0.3 Development machine constraints

- The development host is an Apple Silicon Mac with **8 GB RAM**, Docker Desktop limited to **4 GB**, and about **35 GB of free disk**.
- The default `docker compose up` profile must stay lean. Put Playwright, k6, monitoring and anything else heavy behind optional profiles, and run them on demand only.
- Prefer slim or alpine images, multi-stage builds and shared base layers. Avoid keeping many large images around.
- Check `docker system df` periodically and report disk pressure in PROGRESS.md.
- Clean up only Conspectus resources, filtered by Conspectus labels or the Compose project name. Never run global prune commands. If disk space blocks progress, ask the owner.
- Local benchmarks on this Mac are not production numbers. Label them as such.

### 0.4 Repository, licensing and publication

- One **public** monorepo on GitHub. This replaces the private/public repository split in Section 25. Treat every commit as published.
- License: **Apache-2.0**. Add LICENSE and NOTICE files and a third-party license inventory.
- The SDK, simulator and examples live as self-contained folders that could be extracted into separate repositories later. Do not create additional GitHub repositories.
- Never commit secrets, tokens, real credentials, production `.env` files or research data. Add secret scanning (for example gitleaks) to CI and as a documented pre-commit check.
- The domain name, architecture and code may be public. Server IPs, tokens and production configuration values may not.

### 0.5 Git workflow

- Work on a short-lived branch per feature or fix. Open a pull request with `gh`, including a description, test evidence and any known limitations.
- When CI passes, you may squash-merge your own pull requests to `main`. You are authorized to push feature branches, open pull requests and merge them.
- Never force-push to `main`, rewrite published history, delete the repository, change repository settings, create releases or publish packages or images.
- Keep `main` green. If a merge breaks `main`, fixing it is the top priority.

### 0.6 Domains and routing

- Production base domain: `conspectus.cyclebyte.dev`.
- App: `conspectus.cyclebyte.dev`. Events: `<event-slug>.conspectus.cyclebyte.dev`.
- Reserved slugs (events cannot use these): `www`, `app`, `api`, `admin`, `demo`, `status`, `docs`, `mqtt`, `ingest`, `mail`, `auth`, `static`, `assets`, plus anything else you reserve for infrastructure. Keep the list in shared config.
- Local development: `conspectus.localhost` and `<event-slug>.conspectus.localhost`. No public DNS is needed.
- The domain's DNS is hosted at Squarespace, which has no API suitable for automated DNS-01 challenges. The production plan is to delegate the `conspectus.cyclebyte.dev` subdomain to DigitalOcean DNS with NS records, then use Traefik's DNS-01 challenge with a DigitalOcean API token for the wildcard certificate. Document this in DEPLOYMENT.md. Ask the owner for the delegation and the token only when production deployment work begins (stretch).

### 0.7 Infrastructure as code

- Terraform (stretch) may define the DigitalOcean firewall, the DNS records in the delegated zone and, optionally, an import of the existing droplet. Never run `terraform apply` or any command that changes cloud resources. Provide `plan`-only instructions for the owner.
- Ansible (stretch) prepares an existing Ubuntu VM: Docker, firewall, SSH hardening and updates only. Do not run it against any host without the owner's authorization.

### 0.8 Usage budget

- The owner is on the Claude Pro plan, so usage limits will interrupt sessions. Work economically: read files in a targeted way, run focused tests while iterating and the full suite before merging, and avoid unnecessary subagents or repeated full-repository scans.
- Commit small, coherent units and update PROGRESS.md before any long-running step, so an interrupted session can resume immediately.

### 0.9 Tooling

- gstack and other external workflow skill packs are not used for this project.
- Browser checks and visual review use Playwright inside Docker (Section 26).

### 0.10 What to ask the owner for, and when

Ask only when the work actually reaches the point of needing it:

- DigitalOcean DNS delegation of `conspectus.cyclebyte.dev` and an API token: at production deployment.
- Production SMTP provider credentials: at production deployment.
- Satellite or terrain tile provider keys: optional. Until then, show those layers as unavailable.
- Anything requiring payment, publishing packages or images, or public deployment.

### 0.11 Owner update (2026-12-01): hosting is Azure

- Production will run on **Azure**, not DigitalOcean. This overrides every DigitalOcean reference in this document (§0.6 DNS delegation and DNS-01 provider, §0.7 Terraform scope, §0.10, and the hosting references in the original specification below).
- Read them as: an Azure Linux VM running Docker; `conspectus.cyclebyte.dev` delegated from Squarespace to an Azure DNS zone; Traefik DNS-01 with the Azure DNS provider; Terraform (plan-only) targeting Azure resources. The capacity target (about 2 vCPU / 4 GB, 2 concurrent events) is unchanged until the owner says otherwise.
- What to ask for at production deployment: the Azure DNS zone delegation and credentials for DNS-01 (a service principal scoped to the zone, or a managed identity), plus SMTP credentials.

### 0.12 Owner update (2026-12-02): finish the original specification

- After the S19 requirements gap analysis (`docs/GAP-ANALYSIS.md`), the owner approved every essential gap for implementation as milestones **S20–S31** (see ROADMAP.md), to run autonomously without stopping between milestones. This replaces the "stop after each milestone and ask" rule in §0.1 for these milestones; the scope-check rule still applies to anything outside the approved gap analysis.
- Preserve M0–S18: no rebuilds, rewrites or stack replacements. Additions only, plus fixes for the defects the audit found.
- **No pushes to shared remotes** without authorization (this suspends the push/PR/merge part of §0.5 for S20–S31): work is committed locally, merged into the local `main`, and validated with the containerized test suites instead of GitHub CI.
- Alert notifications stay in-app only. The five §25 repository packages are prepared as local folders and documented, never published.
- S26 (design) is bounded by deliverables, not days: one full refinement pass and up to two corrective visual QA passes.
- External dependencies (Azure, DNS, SMTP, map provider keys, hardware, live LoRaWAN servers) are documented and never block unrelated work.

### 0.13 Owner update (2026-12-02): reporting interval and export formats

- Free beta and public demo: one reading per device every 10 seconds at most, configurable by product tier; configurable by tier (ADR 0034). Paid tiers were dropped by §0.16.
- **Native Excel (.xlsx) export is removed** from the product. JSON Lines (with the original payloads) is the primary raw telemetry format; CSV, GeoJSON and Parquet are provided for analysis and interoperability (spreadsheet tools open the CSV). This overrides the format list in Section 17 and the Excel mentions elsewhere.
- Analytics, PDF reports and the complete archive must work for a full free-tier event, with live ingestion unaffected while they run (ADR 0035).

### 0.14 Owner update (2026-12-03): hosting is DigitalOcean (supersedes §0.11)

- Production runs on **one DigitalOcean Droplet** (Premium Intel, 1 vCPU / 2 GiB / 70 GB, about $16/month) to keep a portfolio project affordable. This overrides §0.11 and every Azure reference.
- Capacity on that size: **one research event plus the public demo** (ADR 0038). Larger events use a reversible CPU/RAM-only resize.
- `conspectus.cyclebyte.dev` is delegated from Squarespace to DigitalOcean DNS with NS records for the subdomain only; the rest of `cyclebyte.dev` stays at Squarespace. Wildcard certificate via Traefik DNS-01 with a DNS-scoped DigitalOcean token. Mail through Resend.
- The owner authorized setting up and testing on the Droplet over SSH with a dedicated deploy key. Secrets are entered by the owner on the server; anything in the DigitalOcean, Squarespace or Resend consoles stays with the owner.
- The owner approved pushing S19–S29 to GitHub as one pull request (#22, merge on green CI). Later pushes still need the owner's go-ahead under §0.12 unless the owner lifts it.

### 0.15 Owner update (2026-12-03): iOS guest app (overrides §23 and §29 on native apps)

- Build a **native iPhone app** (ADR 0040) that does two things only: a guest invited to an event **watches** it (live map, devices, alerts; read-only), and may **opt in to share the phone's location** as a device on that event, and opt out at any time.
- Sign-in is the same email code as the website. Apple's reviewers get a fixed code for one review address, limited to a dedicated review event.
- The Docker-only rule does not apply to the iOS app (Xcode and the simulator on the Mac; device testing with the owner). Server changes for the app stay Docker-only.
- **Owner update 2026-12-04:** the app also lets anyone, signed in or not, watch the public demos (the same simulations as the website's demo page) to learn how watching works, and has a Settings screen (appearance, map style, account, links). Push notifications were planned as I3b but the owner dropped them on 2026-12-04 after testing I3.
- Milestones I0–I5 in ROADMAP.md. TestFlight and App Store submission only with the owner's go-ahead.

---

### 0.16 Owner update (2026-12-04): free, no pricing (overrides §1, §4, §22 and every commercial mention)

- "Built for people. Not profit. Free forever. No ads. No tracking. No subscriptions. No in-app purchases." (Cyclebyte)
- Wording (owner, 2026-12-04, later): say "free" or "free to use", not "free forever": no promise about the future.
- Remove every mention of pricing, plans, paid tiers and money from the product, website and app. No "coming soon" offers. Limits still exist and are stated plainly, the same for every account.
- `/pricing` becomes `/free` (redirected); tiers remain only as a limits mechanism (ADR 0042). Where the original specification says commercial product, paid offerings, subscriptions or a free beta, read: a free, open-source service for researchers.

## Original Specification — CONSPECTUS Autonomous Product Development

## 1. Objective

Design, architect, develop, test, document, and prepare for production deployment a complete commercial web application called **Conspectus**.

**Name:** Conspectus — Latin for view, observation, and survey.

**Tagline:** Observe. Analyze. Discover.

**Product description:** On-demand IoT monitoring and research infrastructure.

**Product philosophy:** Your devices. Your research. Your data.

Conspectus is a self-service, on-demand Common Operating Picture (COP) platform for university researchers, engineers, IoT developers, and organizations conducting temporary field experiments and operations.

The idea originates from my professional experience working at universities, where researchers frequently required temporary COP applications to visualize GPS-enabled IoT devices, monitor telemetry, establish geofences, and collect research data.

These applications were often needed for only a few days, yet required significant engineering effort, infrastructure configuration, database management, hosting, and maintenance.

Conspectus eliminates these obstacles by providing researchers with automatically provisioned, temporary, isolated research environments.

This project has two equally important objectives:

- Become a legitimate commercial SaaS product, initially launched as a free public beta.
- Serve as a professional engineering portfolio demonstrating microservices, distributed systems, DevSecOps, container orchestration, infrastructure automation, geospatial engineering, real-time processing, security, and system architecture.

Do not treat this as a toy application, generic CRUD dashboard, or disposable proof of concept. Build it with the intention of supporting real researchers and physical IoT devices.

Use `conspectus` consistently for technical identifiers, repository names, package namespaces, service names, container names, and application branding.

This is a fresh development project. Do not assume that any previous implementation exists or is valid.

## 2. MANDATORY: Docker-Only Architecture

This section establishes a non-negotiable architectural constraint that takes precedence over every other technical instruction in this document.

**The entire Conspectus application must be containerized using Docker.**

This applies equally to:

- Local development.
- Dependency installation.
- Application builds.
- Database migrations.
- Database initialization.
- Automated testing.
- Integration testing.
- Performance benchmarking.
- Background processing.
- Production deployment.
- Temporary event provisioning.

### Prohibited host installations

Do not install any of the following directly on the host operating system:

- Node.js.
- npm, pnpm, or Yarn.
- PostgreSQL.
- PostGIS.
- Redis.
- Mosquitto.
- Python application runtimes.
- Next.js dependencies.
- Fastify dependencies.
- Traefik.
- Nginx.
- Prometheus.
- Grafana.
- Playwright browsers.
- Database administration software.
- Application-specific system libraries.
- Build toolchains.
- Other application runtimes or supporting services.

Do not use Homebrew, apt, pip, npm, or another host package manager to install application dependencies outside Docker.

System package installation within Dockerfiles is permitted.

The host machine should require only:

- A supported operating system.
- Docker Desktop or Docker Engine.
- Docker Compose.
- Git.
- Essential operating system administration, networking, and deployment tools.

Git, the coding agent, editors, SSH, firewall utilities, and cloud deployment tools are permitted host-side tools. They are not application runtime dependencies.

Do not install, upgrade, or modify host software without authorization.

If Docker is not installed or running, identify the blocker. Do not bypass the requirement by installing native application services.

### Containerized services

All application services must run in containers, including:

- Next.js frontend.
- Fastify backend.
- Authentication services.
- Persistent control-plane database.
- PostgreSQL and PostGIS databases.
- Redis.
- Mosquitto MQTT broker.
- Traefik reverse proxy.
- Event orchestration services.
- Telemetry ingestion services.
- Event-specific processing workers.
- Analytics workers.
- Export and reporting workers.
- Device simulators.
- Development email services.
- Monitoring and observability tools.
- Database migration jobs.
- Automated test runners.
- Browser testing environments.
- Performance benchmarking tools.

Do not require externally hosted databases or managed cloud infrastructure for the core application.

Third-party email delivery and map tile services may be configurable external integrations, but local development must remain functional without paid services.

### Docker implementation standards

Use:

- Docker Compose.
- Multi-stage Dockerfiles.
- Supported, appropriately pinned base images.
- Reproducible dependency lockfiles.
- Docker-managed named volumes.
- Dedicated event-specific volumes.
- Internal Docker networking.
- Docker DNS and service discovery.
- Container health checks.
- Appropriate startup dependencies.
- Restart policies.
- CPU and memory limits.
- PID limits where appropriate.
- Log rotation.
- Non-root application processes wherever practical.
- Read-only container filesystems where practical.
- Minimal production images.
- Secure secret injection.
- Development bind mounts and hot reloading where appropriate.

Do not use privileged containers unless an exceptional technical requirement is documented and explicitly authorized.

Do not expose database ports, Redis ports, or internal service ports publicly in production.

Only expose services that require legitimate external connectivity.

Support ARM64 and AMD64 development and deployment environments where practical. Local development may occur on an Apple Silicon Mac, while production may use an AMD64 Ubuntu VM.

Do not require unnecessary emulation when native-compatible container images are available.

### Local development experience

Provide a root-level Docker Compose configuration and supporting development configuration.

After any documented initial environment configuration, the entire development platform should be launchable using:

```bash
docker compose up --build -d
```

Support standard Docker Compose commands for inspecting services, viewing logs, restarting services, and stopping the application.

Provide documented container-based commands for:

- Installing dependencies.
- Running database migrations.
- Seeding development data.
- Executing unit tests.
- Executing integration tests.
- Executing browser tests.
- Executing performance benchmarks.
- Running linting and type checks.
- Building production images.
- Resetting development fixtures.

For example, use `docker compose run --rm` or `docker compose exec` for development operations rather than requiring native application runtimes.

Do not run native `npm install`, `npm run dev`, native PostgreSQL commands, or equivalent host-side application commands.

Provide a containerized development email service, such as Mailpit, to make passwordless authentication testable without an external email provider.

Keep heavyweight monitoring, browser testing, and benchmarking services behind optional Docker Compose profiles where appropriate, so they do not consume resources during ordinary development.

### Production deployment

The production environment will be an existing Ubuntu VM hosted on DigitalOcean.

The production VM should require no application runtime installations beyond Docker and Docker Compose.

Provide production-specific Docker Compose configuration, production images, deployment automation, and operational documentation.

Do not provision or purchase a DigitalOcean VM without authorization.

Do not deploy publicly without authorization.

### Temporary event environments

Every provisioned research event must have a genuinely isolated, dynamically managed Docker environment.

The preferred architecture includes:

- Dedicated event database container.
- Dedicated event database credentials.
- Dedicated event processing worker container or equivalent isolated containerized worker.
- Dedicated research storage volume.
- Dedicated event network.
- Event-specific resource limits.
- Event-specific configuration and secrets.
- Independent event lifecycle.

Benchmark container overhead and database resource consumption before establishing final capacity limits.

Any alternative event isolation design must preserve equivalent security, independent resource ownership, and independently verifiable deletion.

Do not silently replace isolated event environments with an ordinary shared multi-tenant database merely to simplify implementation.

If benchmarks demonstrate that the preferred architecture is unsuitable for the target server, document the results and evaluate resource-efficient alternatives without weakening the agreed isolation requirements.

### Docker orchestration security

Do not give the public-facing web application or ingestion API unrestricted Docker socket access.

Use a dedicated, restricted orchestration service or a narrowly scoped internal orchestration mechanism.

Recognize that Docker daemon access can confer extensive host privileges.

Restrict the orchestration interface to predefined, validated lifecycle operations.

Do not allow users or event configuration to supply:

- Arbitrary container images.
- Arbitrary commands.
- Host filesystem mounts.
- Privileged container options.
- Host network access.
- Arbitrary environment variable injection.
- Docker API requests.

Use trusted image definitions, predictable resource naming, strict validation, resource ownership labels, and authorization checks.

Test the orchestration boundary.

### Cleanup safety

Never use indiscriminate cleanup commands that could affect unrelated Docker projects, containers, databases, networks, or volumes.

Do not run global Docker pruning or destructive host cleanup operations without authorization.

All automated cleanup must target only Conspectus resources belonging to the applicable event.

Use explicit resource ownership identifiers and labels.

Never delete existing host software, unrelated databases, or another project's Docker resources.

### Enforcement

Record this Docker-only requirement in `AGENTS.md`, `PRODUCT.md`, `ARCHITECTURE.md`, `DEPLOYMENT.md`, and the relevant architecture decision records.

Before completing any development phase, verify that no required application runtime or service has been introduced outside Docker.

The project must be reproducible on a clean supported host that has Docker and Git installed but does not have Node.js, PostgreSQL, Redis, or other application runtimes installed.

## 3. Autonomous Development Instructions

You are authorized to independently make reasonable technical, architectural, implementation, and design decisions within the requirements of this document.

Do not stop after producing a plan. Establish the plan internally, document it, and immediately begin implementation.

Work autonomously through all development phases, including:

- Architecture and technical research.
- Dependency selection.
- UI/UX design.
- Frontend and backend implementation.
- Docker infrastructure.
- Database design.
- Security implementation.
- Automated testing.
- Integration testing.
- Browser testing.
- Performance benchmarking.
- Bug fixing.
- Documentation.
- Deployment preparation.

Do not request my approval between phases. I will review the integrated application when it is ready.

Only interrupt me when a genuine external dependency prevents meaningful progress, such as unavailable credentials, permissions, required approvals, or hardware.

If possible, implement a functional containerized local alternative, document the limitation, and continue working on independent components.

Do not purchase services, provision paid cloud resources, publish repositories, or deploy publicly without authorization.

Do not bypass security boundaries, sandbox restrictions, or required external approvals.

### Development continuity

Create and continuously maintain:

- `AGENTS.md` — persistent development instructions, architectural constraints, and engineering standards.
- `PRODUCT.md` — complete product requirements.
- `ARCHITECTURE.md` — system architecture, diagrams, service boundaries, and data flows.
- `ROADMAP.md` — development phases, milestones, and acceptance criteria.
- `PROGRESS.md` — completed work, current work, outstanding requirements, known issues, and next steps.
- `SECURITY.md` — security model, threat assessment, and privacy requirements.
- `TESTING.md` — testing strategy, test results, and performance benchmarks.
- `DEPLOYMENT.md` — development, production deployment, and operational instructions.
- `docs/adr/` — architecture decision records.
- `README.md` — professional project overview.

These documents must remain accurate throughout development and serve as persistent context when sessions are interrupted or context windows are compacted.

Create a traceable requirements checklist so that every agreed product requirement can be tracked from specification through implementation and validation.

Use incremental Git commits with meaningful commit messages.

Do not regress, remove, or reverse previously implemented and validated functionality unless explicitly requested or necessary to correct a documented defect.

When refactoring, preserve existing behavior and rerun regression tests.

If a feature cannot be implemented, document the reason, limitations, and remaining work.

Never represent mocked, incomplete, or untested functionality as production-ready.

Before resuming an interrupted session, inspect the repository, read the persistent documentation, review Git history, and identify the last incomplete milestone.

Do not unnecessarily repeat completed work.

## 4. Product Offering

Conspectus will initially launch as a free public beta.

Anyone may register. Do not restrict access to university email addresses.

The free beta includes:

- Up to 100 IoT devices per event.
- Up to seven days of pre-event testing.
- Up to three days of live event operation.
- Up to 48 hours of post-event analysis and data retrieval.
- One provisioned event per account at a time.
- Advance event scheduling and capacity reservations.
- Capacity-aware telemetry reporting allowances.
- Live device tracking.
- Custom telemetry schemas.
- Device grouping.
- Geofences and configurable alerts.
- Historical playback.
- Research analytics.
- PDF research reports.
- Complete raw telemetry exports.
- Public or private event access.
- Reusable event templates.
- Built-in device simulation.
- Automatic event infrastructure and research data deletion.

Longer studies, additional devices, enterprise capabilities, extended retention, and custom integrations may be offered commercially in the future.

Display future commercial offerings as coming soon where appropriate.

Do not implement payment processing, subscriptions, or Stripe integration during this release.

The purpose of the beta is to validate demand, establish practical infrastructure costs, collect researcher feedback, and demonstrate the complete product.

## 5. Preferred Technology Stack

Use the following stack as the architectural starting point.

All application technologies listed below must execute inside Docker containers.

| Component | Preferred technology |
|---|---|
| Frontend | Next.js and TypeScript |
| UI | Tailwind CSS and shadcn/ui |
| Backend | Node.js, Fastify, TypeScript |
| Database | PostgreSQL |
| Geospatial database | PostGIS |
| Flexible telemetry | PostgreSQL JSONB |
| Time-series storage | PostgreSQL partitioning where justified |
| Maps | MapLibre GL JS |
| Street map provider | OpenFreeMap |
| Geospatial calculations | Turf.js |
| Map drawing | Terra Draw or suitable equivalent |
| MQTT broker | Eclipse Mosquitto |
| Message processing | Redis Streams |
| Real-time updates | WebSockets |
| Charts | Apache ECharts |
| Reverse proxy | Traefik |
| Containers | Docker |
| Orchestration | Docker Compose |
| Development email | Mailpit |
| Hosting | DigitalOcean Ubuntu VM |
| CI/CD | GitHub Actions |
| Configuration management | Ansible |
| Infrastructure as code | Terraform |
| Monitoring | Prometheus and Grafana, resource permitting |
| Load testing | k6 |
| Browser testing | Playwright |
| Unit testing | Vitest |
| API documentation | OpenAPI |

Use a TypeScript monorepo with clearly defined applications, services, packages, and shared contracts.

Prefer Node.js with Fastify rather than NestJS.

Use a supported Node.js LTS release inside the relevant Docker images.

Use compatible, maintained, stable dependencies.

You may substitute technologies when there is a demonstrable improvement in security, compatibility, maintainability, resource consumption, or reliability.

Document significant changes in an architecture decision record.

Do not introduce unnecessary dependencies or infrastructure solely to make the architecture appear sophisticated.

Evaluate third-party dependencies for maintenance status, licensing, security, resource requirements, and production suitability.

Deployment and infrastructure administration tools may operate outside application containers where appropriate, but application services and their build and test dependencies must remain containerized.

## 6. Repository Structure

Establish a clean, understandable monorepo suitable for professional engineering review.

Consider a structure similar to:

```text
conspectus/
├── apps/
│   ├── web/
│   └── api/
├── services/
│   ├── orchestrator/
│   ├── ingestion/
│   ├── event-worker/
│   ├── scheduler/
│   ├── analytics/
│   └── simulator/
├── packages/
│   ├── contracts/
│   ├── validation/
│   ├── ui/
│   ├── sdk/
│   └── geospatial/
├── infrastructure/
│   ├── docker/
│   ├── traefik/
│   ├── terraform/
│   ├── ansible/
│   └── monitoring/
├── tests/
│   ├── integration/
│   ├── security/
│   ├── e2e/
│   └── performance/
├── examples/
├── scripts/
├── docs/
│   └── adr/
├── .github/
│   └── workflows/
├── compose.yaml
├── compose.production.yaml
├── .env.example
├── AGENTS.md
├── PRODUCT.md
├── ARCHITECTURE.md
├── ROADMAP.md
├── PROGRESS.md
├── SECURITY.md
├── TESTING.md
├── DEPLOYMENT.md
└── README.md
```

This structure is illustrative rather than mandatory.

Choose meaningful service boundaries based on actual responsibilities, resource consumption, security requirements, and independent lifecycle needs.

Do not create excessive microservices merely to populate the repository structure.

Keep shared types and API contracts centralized.

Ensure Dockerfiles and Compose configuration are easy to understand, maintain, and reproduce.

## 7. Infrastructure Architecture

Conspectus must demonstrate a practical containerized microservice architecture capable of running on a single inexpensive Ubuntu VM hosted on DigitalOcean.

The initial production reference environment is approximately:

- 2 vCPUs.
- 4 GB RAM.
- 80 GB SSD storage.

These are reference specifications, not guaranteed production capacity.

Design for a fixed infrastructure budget rather than automatically scaling into additional paid cloud resources.

The platform should adapt to the available server capacity.

If demand exceeds available resources, limit new events rather than automatically purchasing additional infrastructure.

### Persistent control plane

Shared platform containers should handle:

- Account authentication.
- Event creation and scheduling.
- Capacity reservations.
- Event orchestration.
- Protocol gateways.
- Reverse proxy and routing.
- Administration.
- Monitoring.
- Platform configuration.
- Feedback management.

Maintain persistent platform data separately from temporary research environments.

### Temporary event environments

Each provisioned event should have independently managed resources, including:

- Dedicated research database.
- Dedicated research storage.
- Event-specific containerized processing services or workers.
- Event-specific device credentials.
- Isolated networking.
- Independently managed resource quotas.
- Automated provisioning and teardown.

Prefer dedicated PostgreSQL/PostGIS event containers and workers.

Shared stateless services are encouraged when they reduce resource consumption without compromising event isolation.

Do not unnecessarily duplicate the frontend, authentication system, reverse proxy, or other shared stateless services for every event.

Benchmark the overhead of isolated environments before establishing production limits.

Preserve the ability to independently provision, isolate, monitor, and destroy an event.

The architecture should support future migration to multiple servers or Kubernetes without requiring a complete application rewrite.

Do not implement Kubernetes deployment in the initial release.

### Architectural philosophy

Prioritize:

- Data isolation.
- Independent event lifecycles.
- Fault containment.
- Resource efficiency.
- Security.
- Maintainability.
- Observability.
- Portability.
- Recoverability.

## 8. Event Lifecycle

Implement a persistent, automated event lifecycle state machine.

Supported lifecycle states should include:

1. Draft.
2. Scheduled.
3. Provisioning.
4. Preflight.
5. Active.
6. Post-event.
7. Destroying.
8. Destroyed.
9. Failed.

Provisioning and destruction must be idempotent, retryable, recoverable, and protected against duplicate execution.

The lifecycle must survive application restarts, container restarts, server restarts, interrupted jobs, and temporary infrastructure failures.

Use persistent lifecycle state rather than relying exclusively on in-memory timers.

### Event creation

Provide a guided onboarding wizard allowing researchers to configure:

- Event name and description.
- Event URL slug.
- Event timezone.
- Start and end dates.
- Preflight period.
- Privacy and access settings.
- Authorized collaborators.
- Expected device count.
- Expected telemetry frequency.
- Telemetry schema.
- Initial map location and configuration.
- Capacity reservation.

Automatically generate a unique event URL, such as:

`coastal-research.events.example.com`

Use wildcard DNS, dynamic routing, and automated TLS rather than creating individual DNS records manually.

Use configurable domain names rather than assuming that any particular Conspectus domain is owned or available.

Support a local-development equivalent that does not require a production domain or public DNS records.

Store timestamps consistently in UTC while displaying appropriate local event times.

### Preflight period

Allow up to seven days of testing before the live experiment.

Researchers should be able to:

- Connect devices.
- Validate credentials.
- Test telemetry.
- Configure geofences.
- Test alerts.
- Run simulations.
- Inspect incoming messages.
- Modify their configuration.
- Clear test telemetry before the experiment begins.

Clearly distinguish test data from research data.

Apply capacity and storage limits during preflight to prevent abuse.

Ensure clearing preflight data cannot accidentally remove active research data.

### Active period

Collect telemetry and provide full COP functionality throughout the scheduled experiment.

Allow authorized researchers to modify devices, groups, telemetry schemas, geofences, alert rules, and relevant dashboard settings while the event is active.

Preserve historical research integrity through configuration and schema versioning where applicable.

### Post-event period

Allow 48 hours for:

- Historical playback.
- Research analytics.
- Report generation.
- Data export.
- Final review.

Reject new measurements recorded outside the experiment window, but permit eligible late-arriving buffered measurements from the active event period within retention and ingestion limits.

Account for delayed uploads when generating or regenerating reports and exports.

Clearly display the expiration time and remaining export window.

### Destruction

At expiration, automatically:

- Revoke event access and device credentials.
- Stop ingestion.
- Stop event workers.
- Stop and remove event containers.
- Destroy research databases.
- Remove event-specific Docker volumes.
- Remove event-specific Docker networks.
- Delete generated exports and reports.
- Remove queued telemetry and cached research data.
- Remove event-related temporary resources.
- Disable or retire event routing.

Implement reconciliation to identify and clean up orphaned resources.

Retain only clearly disclosed minimal administrative metadata necessary for account management, operational integrity, and deletion records.

Do not claim permanent or forensic-grade data destruction unless the implemented infrastructure supports that claim.

Explicitly address logs, backups, snapshots, caches, encryption keys, and storage-provider limitations.

Evaluate event-specific encryption and cryptographic erasure where practical.

Provide users with an event deletion confirmation or receipt that accurately reflects completed deletion operations.

Allow event owners to manually destroy an event early, with appropriate confirmation safeguards.

Never permit stale jobs or delayed messages to recreate a destroyed environment.

Ensure deletion cannot affect neighboring events or persistent platform infrastructure.

## 9. Authentication and Security

Use passwordless email verification codes for human authentication.

Avoid traditional password-based account management.

Support the following roles:

- Platform administrator.
- Event owner.
- Event administrator.
- Event observer.
- Public observer.

Event owners should be able to invite collaborators by email and revoke access at any time.

### Event visibility

Support:

- Private events, enabled by default.
- Public read-only events.
- Email-based access allowlists.
- Optional IP address and CIDR allowlists.

Maintain separate IP restriction policies for dashboard access and device ingestion.

Public access must not expose credentials, private configuration, administrative controls, or unrestricted data exports.

Clearly disclose which research information becomes public.

Use trusted reverse-proxy configuration when determining client IP addresses.

Do not blindly trust user-supplied forwarding headers.

### Security requirements

Implement:

- HTTPS and encrypted protocol connections.
- Secure session management.
- Expiring, single-use verification codes.
- Authentication rate limiting.
- Device-specific credentials.
- Credential rotation and revocation.
- Secure secret management.
- Event authorization on every applicable API request.
- Cross-event isolation.
- Input validation.
- Resource quotas.
- Request and payload size limits.
- Abuse prevention.
- Secure WebSocket authentication.
- MQTT topic-level authorization.
- Administrative audit logging.
- Protection against common web application vulnerabilities.

Use trusted, controlled schema definitions rather than executing arbitrary user-supplied validation code.

Ensure research payloads and authentication secrets are not accidentally recorded in shared infrastructure logs.

Explicitly test attempts to access another event's API, database, exports, WebSocket channels, and MQTT topics.

Use the containerized development email service to test email verification.

Production email delivery should be configurable.

Include appropriate restrictions on cookies and sessions across event subdomains.

Ensure account authorization and event membership are validated by the server rather than relying on frontend controls.

Prevent unauthorized access to internal Docker services.

Never commit secrets, passwords, private keys, production environment files, or sensitive research data into Git.

## 10. IoT Device Communication

Conspectus should support physical and simulated IoT devices.

Researchers are responsible for configuring their firmware or applications to communicate with Conspectus.

Support:

- HTTPS REST API.
- MQTT over TLS.
- Secure WebSockets.
- LoRaWAN integration through gateways.
- An extensible protocol adapter architecture.

Implement REST ingestion first, establish and validate the shared telemetry pipeline, then add the remaining protocol adapters.

Do not implement CoAP.

All supported protocols must normalize messages into a common telemetry ingestion pipeline.

Do not build a complete LoRaWAN network server.

Provide practical gateway or network-server integration examples and authenticated forwarding adapters.

### Device registration

Support:

- Manual device registration.
- Bulk CSV registration.
- Automatic registration using restricted event enrollment tokens.
- Device aliases and descriptions.
- Device groups.
- Individual device credentials.
- Credential revocation.
- Device connectivity testing.
- Device status monitoring.
- Configurable expected reporting intervals.
- Offline detection.

Enrollment credentials should have explicit expiration, permissions, and device limits.

Automatically generate event-specific API documentation and connection instructions.

Provide working integration examples for:

- cURL.
- Python.
- JavaScript.
- ESP32.
- Arduino-compatible devices.
- Raspberry Pi.
- MQTT clients.

Where practical, provide QR codes or convenient provisioning information for device configuration.

Do not unnecessarily expose long-lived credentials through URLs or QR codes.

Clearly distinguish tested integration examples from examples that require physical hardware validation.

Do not claim that all hardware platforms have been physically tested if validation was performed using software simulators.

The integration examples may be used on researchers' external physical devices. This does not change the requirement that the Conspectus platform itself runs entirely inside Docker.

## 11. Custom Telemetry Schemas

Flexible telemetry is a core product differentiator.

Researchers must be able to define their own key-value telemetry schemas through the event configuration interface without writing code.

Support field definitions including:

- Field name.
- Display label.
- Data type.
- Measurement unit.
- Required or optional status.
- Minimum and maximum values.
- Enumeration values.
- Default visualization.
- Warning thresholds.
- Description.

Support numeric, integer, string, Boolean, timestamp, and appropriately bounded structured JSON values.

Allow researchers to map custom telemetry fields to standard semantic properties such as:

- Latitude.
- Longitude.
- Altitude.
- Battery level.
- Speed.
- Heading.
- Signal strength.

Do not require every device to have GPS capability.

Stationary devices should support manually assigned locations.

Devices without any geographic location should remain fully usable through the telemetry dashboard.

Example payload:

```json
{
  "message_id": "unique-message-id",
  "device_id": "drone-001",
  "timestamp": "2026-12-07T10:30:00Z",
  "latitude": 10.3105,
  "longitude": 123.9784,
  "altitude": 45.2,
  "battery": 78,
  "speed": 12.5,
  "temperature": 32,
  "flight_mode": "AUTO",
  "armed": true
}
```

Automatically use schema definitions to generate:

- Device information panels.
- Telemetry charts.
- Filters.
- Validation rules.
- Alert configuration options.
- Analytics.
- Export columns.

Support schema modifications during an active event through schema versioning.

Preserve previously collected data and its associated schema.

Maintain original accepted research payloads separately from normalized telemetry.

Support additional payload fields according to configurable validation policies without silently discarding original research data.

Include schema templates for common device categories to reduce initial setup time.

## 12. Telemetry Reliability and Offline Collection

Scientific research requires reliable data collection.

Implement:

- Unique message identifiers.
- Measurement timestamps.
- Server receipt timestamps.
- Durable message storage.
- Duplicate detection.
- Idempotent ingestion.
- Out-of-order message handling.
- Batch ingestion.
- Backpressure.
- Explicit error responses.
- Retry guidance.
- Bounded queues.
- Graceful recovery following service interruption.

A successful application-level acknowledgement must indicate that telemetry has been durably accepted.

Do not acknowledge successful ingestion before the applicable durability guarantees have been satisfied.

Do not confuse transport-level MQTT acknowledgements with application-level persistence guarantees.

Document the delivery and acknowledgement semantics for each protocol.

Ensure queued data survives applicable container restarts using an appropriate persistence strategy.

Support offline devices by providing SDKs and firmware examples capable of locally buffering telemetry and uploading it after connectivity is restored.

Preserve the original measurement timestamps.

The platform must correctly handle delayed and duplicate uploads without corrupting historical analysis.

Support bounded local buffering, retry policies, exponential backoff, and clear handling of unsuccessful uploads.

The platform cannot recover telemetry that a device never recorded. Document this limitation.

Include a live telemetry inspector showing:

- Accepted messages.
- Rejected messages.
- Validation errors.
- Connection status.
- Last received timestamp.
- Reporting frequency.

Bound the storage and retention of rejected payloads to prevent abuse.

Provide researchers with sufficient diagnostic information to identify firmware, payload, authentication, and connectivity problems independently.

## 13. Common Operating Picture

Build a polished, professional, map-first COP interface.

Do not build a general-purpose drag-and-drop dashboard builder.

Use a standard dashboard with dynamically generated telemetry panels and configurable display options.

The primary navigation should include:

- Overview.
- Live Map.
- Devices.
- Groups.
- Geofences.
- Alerts.
- Playback.
- Analytics.
- Reports.
- Data Export.
- Event Settings.

The COP should emphasize operational awareness, clarity, real-time monitoring, and research usability.

### Mapping

Use MapLibre GL JS.

Support:

- Street maps.
- Satellite imagery.
- Terrain.
- 3D terrain visualization.
- Altitude visualization.
- Live device markers.
- Device clustering.
- Device colors and icons.
- Group filtering.
- Historical movement trails.
- Heatmaps.
- Custom markers.
- Waypoints.
- Distance measurements.
- Area measurements.
- Polygon, circle, and rectangle drawing.
- KML import.
- GeoJSON import.
- Map overlays.
- Automatic map fitting.
- Configurable map layers.

Use a suitable free street map provider, preferably OpenFreeMap, as the default.

Make satellite imagery, elevation data, and alternative map providers configurable.

Do not require a paid mapping subscription for the core product.

Clearly indicate unavailable layers when the appropriate provider has not been configured.

Respect provider attribution, licensing, and usage requirements.

Do not assume that a third-party free map provider offers guaranteed availability or unlimited commercial usage.

Provide appropriate fallback states if map tiles are unavailable.

### Device detail panels

Selecting a device should display:

- Device name and identifier.
- Group membership.
- Online or offline status.
- Last seen time.
- Current geographic location.
- Latest telemetry.
- Historical telemetry graphs.
- Movement trail.
- Recent alerts.
- Device configuration.

Optimize map updates to prevent excessive rerendering and browser resource consumption.

Support desktop, tablet, and mobile screen sizes.

Batch or coalesce visual updates where appropriate without dropping underlying research measurements.

Avoid loading complete historical datasets into browser memory when only a subset is needed.

## 14. Geofences and Alert Engine

Provide an intuitive, no-code rule configuration interface.

Researchers should be able to create rules such as:

- Battery falls below a threshold.
- Device has not reported for a specified duration.
- Temperature exceeds a limit.
- Altitude exceeds a limit.
- Device enters a geofence.
- Device exits a geofence.
- Device remains within a zone.
- Device approaches another device within a specified distance.
- A custom telemetry field matches a configured condition.

Support rules targeting individual devices, groups, or all devices.

Include configurable:

- Severity.
- Thresholds.
- Cooldowns.
- Persistence duration.
- Alert acknowledgement.
- Enable and disable controls.

Implement efficient geospatial evaluation and proximity checking.

Avoid unnecessary all-device comparisons for every incoming message.

Handle delayed telemetry carefully so historical measurements do not generate misleading current operational warnings.

Distinguish historical events, current alerts, acknowledged alerts, and resolved conditions.

Notifications should be in-app only during the initial release.

Do not implement email, SMS, or external webhook alert delivery.

## 15. Historical Playback

Historical playback must be a first-class research feature.

Provide:

- A timeline scrubber.
- Play and pause controls.
- Playback speed selection.
- Date and time selection.
- Device and group filtering.
- Historical geographic positions.
- Movement trails.
- Telemetry values at the selected time.
- Geofence events.
- Historical alerts.
- Research annotations.

Allow researchers to move between live operation and historical playback without confusing historical positions with current device positions.

Ensure playback remains responsive with large datasets through efficient queries, pagination, aggregation, and appropriate sampling.

When data is missing or interpolated, clearly indicate that distinction.

Preserve accurate historical timestamps and support comparisons across devices.

Allow authorized researchers to add timestamped research annotations marking important moments in an experiment.

## 16. Research Analytics

Provide conventional statistical and geospatial analysis without AI.

Include:

- Total telemetry messages.
- Device availability.
- Device uptime.
- Reporting frequency.
- Missing or delayed messages.
- Minimum, maximum, mean, median, and appropriate variability measures.
- Telemetry trends.
- Device and group comparisons.
- Battery consumption.
- Distance traveled.
- Speed statistics.
- Time spent within geographic zones.
- Geofence violations.
- Alert frequency.
- Telemetry distribution.
- Configurable statistical outlier detection.
- Heatmaps and spatial coverage.

Generate analytics according to available telemetry fields and their defined semantic mappings.

Clearly communicate missing data, assumptions, sampling, calculation methods, and limitations.

Do not fabricate statistics for unavailable fields.

Distinguish measured values from derived estimates.

Only calculate metrics such as message loss when the available data supports a meaningful estimate.

Do not use generative AI, external LLM APIs, or AI-powered analysis.

Execute resource-intensive analytics through bounded containerized background workloads.

Ensure analytics cannot overwhelm live telemetry ingestion.

## 17. Reporting and Data Ownership

Researchers must be able to retrieve all their research data without vendor lock-in.

Support individual exports and a complete downloadable event archive.

Supported formats should include:

- Raw JSON or JSON Lines (the primary raw format, with original payloads).
- CSV.
- GeoJSON.
- Parquet where appropriate.
- PDF.

(Native Excel export was removed by the owner, see §0.13.)

Preserve all original accepted telemetry messages in their original payload representation, including fields not displayed in the dashboard.

Where exact payload preservation is required, retain the original JSON representation rather than relying exclusively on normalized JSONB.

Provide a separate metadata envelope for receipt timestamps, schema versions, device association, and processing information.

Exclude credentials and authorization secrets from exports.

Provide a separately identified export of rejected payloads and validation errors within configured diagnostic retention limits.

An example complete event archive:

```text
conspectus-event-export.zip
├── README.md
├── manifest.json
├── report.pdf
├── event-config.json
├── telemetry-schema.json
├── schema-history.json
├── devices.csv
├── device-groups.json
├── telemetry/
│   ├── raw-messages.jsonl
│   ├── telemetry.csv
│   ├── telemetry.parquet
│   └── locations.geojson
├── geofences.geojson
├── alerts.json
├── annotations.json
├── analytics.json
└── charts/
```

Include a manifest documenting export completeness, timestamps, formats, and checksums where appropriate.

Generate exports efficiently without loading entire research datasets into memory.

Apply export authorization, temporary download expiration, resource quotas, and cleanup policies.

Ensure long-running export jobs cannot compromise live telemetry ingestion or survive event destruction.

Store generated exports in event-owned temporary storage, not uncontrolled shared host directories.

### PDF research reports

Generate professional, publication-friendly reports containing:

- Event overview.
- Research duration.
- Device and group summaries.
- Geographic coverage.
- Maps and movement trails.
- Telemetry graphs.
- Statistical summaries.
- Device availability.
- Geofence activity.
- Alert history.
- Research annotations.
- Data quality observations.
- Methodology and calculation descriptions.

Allow researchers to preview and download their reports.

Clearly label any incomplete data or provisional analysis.

Use consistent, professional report formatting appropriate for academic documentation, grant reporting, engineering reviews, and presentations.

PDF generation and any required browser or rendering dependencies must execute inside containers.

## 18. Reusable Event Templates

Allow researchers to save event configurations independently of temporary research data.

Templates may include:

- Telemetry schemas.
- Device group definitions.
- Geofences.
- Map configurations.
- Alert rules.
- Dashboard preferences.
- Device configuration patterns.

Do not retain historical telemetry, device credentials, research annotations, or generated reports as part of a reusable template.

Geographic configurations can themselves be sensitive.

Require explicit user consent when saving locations and geofences beyond the event retention period.

Templates should allow researchers to quickly launch recurring experiments.

Provide built-in templates for:

- GPS tracking.
- Drone research.
- Robotics.
- Environmental monitoring.
- Weather stations.
- Search-and-rescue exercises.

Each cloned event must receive new credentials, independent storage, independent event resources, and its own lifecycle.

## 19. Built-In IoT Simulator

Implement a fully functional containerized simulator using the actual telemetry ingestion pipeline.

Do not simply animate fake devices in the frontend.

Support:

- Stationary sensors.
- Random movement.
- Waypoint navigation.
- Drone formations.
- Vehicle movement.
- Configurable reporting intervals.
- Battery depletion.
- Sensor fluctuations.
- Intermittent connectivity.
- Delayed messages.
- Duplicate messages.
- Offline buffering.
- Geofence violations.
- Invalid payload generation for testing.

Allow researchers to configure and operate up to their event's device limit using simulated devices.

Include deterministic simulation modes and reproducible random seeds for automated testing.

Provide simulation controls including start, pause, stop, reporting frequency, device count, and scenario configuration.

Clearly distinguish simulated devices and synthetic research data from physical devices.

### Public interactive demo

The public landing page must include a prominent **Launch Live Demo** action.

Provide preconfigured demonstrations such as:

1. Drone swarm research.
2. Environmental monitoring.
3. Autonomous ground robotics.
4. Search-and-rescue simulation.

The demonstrations should showcase live telemetry, maps, geofences, alerts, device statistics, analytics, and historical playback.

A recruiter or prospective researcher should be able to understand the product without registering or connecting physical hardware.

Isolate public demonstrations from real researcher environments.

Use bounded demo sessions, synthetic data, strict resource quotas, and abuse prevention.

Do not create unrestricted dedicated container stacks for every anonymous page visitor.

Evaluate a resource-efficient demonstration architecture that uses genuine backend ingestion while protecting production research capacity.

Make the demonstration compelling enough to showcase the complete architecture and product capabilities while keeping infrastructure consumption predictable.

## 20. Capacity Management and Scheduling

Conspectus must operate within a fixed server budget.

Do not automatically purchase or provision additional servers when capacity is reached.

Implement a capacity-aware resource manager using measurable constraints, including:

- CPU utilization.
- Available memory.
- Disk space.
- Database storage.
- Messages per second.
- Payload sizes.
- Queue depth.
- Active device count.
- Concurrent event environments.
- Connected dashboard viewers.
- Export generation workloads.
- Network consumption.
- Container resource consumption.

Support configurable global and per-event limits.

Reserve sufficient resources for the control plane, operational recovery, and existing research environments.

Apply CPU, memory, and other appropriate resource limits to temporary event containers and background processing workloads.

Configure conservative database memory consumption and connection limits for the target server.

Do not allow hundreds of database connections or excessive database defaults to consume the entire host memory allocation.

### Adaptive telemetry allowances

When few events are running, researchers may be permitted higher reporting frequencies.

When many events are running, new events may receive lower available capacity or be placed on a waiting list.

Do not silently reduce an existing researcher's reserved capacity because another researcher creates an event.

Distinguish between:

- Reserved event capacity.
- Opportunistic additional capacity.
- Temporary infrastructure protection and emergency throttling.

Clearly communicate limits, throttling, backpressure, and rejected telemetry.

Determine practical limits through benchmarking rather than arbitrary assumptions.

Consider message frequency, payload size, total storage, and processing requirements together rather than relying solely on device count.

Use admission control to avoid promising capacity that the server cannot provide.

Prevent excessive disk consumption through application-level storage quotas, monitoring, and supported infrastructure limits.

Do not assume Docker named volumes automatically provide enforceable storage quotas.

### Advance scheduling

Allow researchers to reserve event capacity in advance.

Reservations must account for the complete provisioned lifecycle, including preflight, active operation, and post-event retention.

Provide:

- Capacity availability calendar.
- Reservation confirmation.
- Reservation cancellation.
- Alternative available dates.
- Waiting list.
- Automatic provisioning.
- Recovery from failed provisioning.

Prevent capacity oversubscription and abusive reservation behavior.

Avoid requiring the server to run unused event containers long before their scheduled preflight period.

## 21. Platform Administration

Build a separate, secure administration dashboard for the platform operator.

Include:

- Active and scheduled events.
- Events in preflight.
- Events awaiting destruction.
- Failed event environments.
- Total connected devices.
- Telemetry ingestion rates.
- CPU utilization.
- Memory utilization.
- Disk utilization.
- Network utilization.
- Queue depth.
- Container resource consumption.
- Database storage consumption.
- Capacity reservations.
- Platform health.
- Feedback and bug reports.
- Operational audit logs.
- Deletion status.

Administrative controls should include:

- Pause new registrations.
- Pause new event creation.
- Configure global capacity limits.
- Configure event quotas.
- Manage reservations.
- Enable maintenance mode.
- Suspend abusive accounts.
- Retry failed provisioning.
- Retry failed destruction.
- Investigate infrastructure failures.

Do not provide routine administrative access to private research telemetry.

Implement least-privilege access and audit administrative actions.

Document the distinction between application-level privacy controls and the underlying infrastructure access available to authorized server operators.

Provide clear operational diagnostics without exposing research payloads or credentials.

Include a public-facing system status page that reports appropriate service availability information without exposing internal infrastructure details.

The administrator dashboard must not become an unrestricted Docker management interface.

Only expose predefined, authorized administrative operations.

## 22. UI/UX and Branding

Create a sophisticated, distinctive commercial product identity for Conspectus.

### Brand identity

**Product name:** Conspectus

**Meaning:** View, observation, survey.

**Tagline:** Observe. Analyze. Discover.

**Product descriptor:** On-demand IoT monitoring and research infrastructure.

**Suggested primary landing page headline:**

Your entire field operation. One unified view.

**Supporting description:**

Deploy temporary IoT environments, visualize connected devices in real time, and transform field telemetry into meaningful research insights. No infrastructure to manage.

### Visual direction

The visual identity should draw inspiration from:

- Scientific instrumentation.
- Precision engineering.
- Roman cartography and surveying.
- Aerospace mission-control interfaces.
- Modern scientific visualization.
- Sophisticated Starfleet-style operational interfaces.

Do not directly copy Star Trek logos, typography, copyrighted interface designs, fictional organization insignia, or recognizable franchise assets.

The aesthetic should feel futuristic but credible, technical but approachable, and suitable for professional researchers.

Design an original logo and visual identity that communicate observation, geographic awareness, distributed sensors, telemetry, or a unified operational picture.

Explore restrained visual motifs such as coordinate grids, concentric observation rings, cartographic lines, and connected geographic points.

Use these motifs purposefully rather than as excessive decoration.

### Interface design

Avoid generic AI-generated dashboard aesthetics, excessive gradients, unnecessary cards, oversized headings, excessive whitespace, and excessive visual clutter.

The application should feel like professional operational and scientific software.

Use:

- A restrained, consistent color palette.
- Clear typography.
- Purposeful visual hierarchy.
- Accessible controls.
- Consistent iconography.
- Information-dense operational views.
- Clear live and historical indicators.
- Appropriate loading and error states.
- Helpful empty states.
- Responsive layouts.
- Light and dark themes.
- Consistent spacing and design tokens.
- Clear distinction between informational, warning, and critical operational states.

The map should be the centerpiece of the COP, not a small widget buried inside a generic administration dashboard.

Prioritize usability and accessibility over visual effects.

Use meaningful transitions and animation where they improve operational awareness.

### Public landing page

Design a professional, fast, responsive, and visually impressive landing page explaining:

- What Conspectus does.
- The infrastructure problem it solves.
- Who it is designed for.
- How temporary event environments work.
- Supported device protocols.
- Custom telemetry capabilities.
- Mapping and geospatial analysis.
- Research data ownership.
- Privacy and data retention.
- Free beta offering.
- Example use cases.
- Interactive demonstration.
- Developer documentation.
- Future commercial capabilities.

Include clear calls to action:

- Create an event.
- Launch live demo.
- Explore documentation.

Visitors should understand the product without requiring prior knowledge of the term Common Operating Picture.

The researcher onboarding experience should take approximately five minutes for a straightforward event, excluding device firmware configuration.

This is a usability target to validate, not a marketing guarantee.

Optimize public pages for performance, accessibility, discoverability, and search engine visibility.

Ensure operational dashboards and authenticated research environments are not accidentally indexed by search engines.

## 23. Mobile PWA

Make Conspectus a responsive, installable Progressive Web App.

Desktop should remain the primary interface for event setup and research analysis.

Mobile should prioritize:

- Live map.
- Device status.
- Alerts.
- Individual device telemetry.
- Group filtering.
- Event status.
- Basic operational monitoring.

Support installation on compatible mobile browsers.

Provide useful offline and disconnected states.

Do not cache sensitive research data indiscriminately through service workers.

Ensure event expiration and access revocation cannot be bypassed by retrieving stale protected responses from application caches.

Clearly distinguish disconnected or stale telemetry from current live information.

Do not develop native iOS or Android applications.

## 24. User Feedback

Include a simple integrated beta feedback mechanism.

Allow users to:

- Report bugs.
- Submit feature requests.
- Describe usability problems.
- Optionally provide relevant diagnostic information.

Provide an administration interface for reviewing and managing feedback.

Never attach private research data, credentials, or raw telemetry to feedback automatically.

Provide appropriate consent and preview controls for optional diagnostic attachments.

Allow the operator to categorize feedback and track its resolution.

## 25. GitHub and Portfolio Strategy

Maintain the complete commercial platform in a private repository.

Structure the project so selected components can later be published independently.

Prepare the following public-facing repositories or repository packages.

### `conspectus`

The public project and portfolio repository.

Include:

- Professional README.
- Product overview.
- Live demo link placeholder.
- Application screenshots.
- Architecture diagrams.
- Docker deployment diagrams.
- Container orchestration lifecycle.
- Service descriptions.
- Engineering challenges.
- Architecture decision records.
- Security and privacy design.
- Verified performance benchmarks.
- Infrastructure lifecycle diagrams.
- Technology stack.
- Development methodology.
- Links to public SDKs, simulators, and examples.

This repository should be suitable for potential employers, technical reviewers, researchers, and prospective collaborators.

### `conspectus-platform`

The private commercial application repository containing:

- Complete frontend and backend.
- Event orchestration.
- Authentication.
- Research data processing.
- Internal administration.
- Docker infrastructure.
- Infrastructure automation.
- Deployment configuration.
- Proprietary platform implementation.

### `conspectus-sdk`

Provide functional, documented device integration libraries suitable for independent public release.

Include working examples, installation instructions, authentication guidance, retry behavior, and offline buffering.

### `conspectus-simulator`

Provide an independently usable simulated IoT device and telemetry generation package.

Include Docker-based execution, reproducible scenarios, configurable workloads, and documentation.

### `conspectus-examples`

Provide practical integration examples for supported protocols and device platforms.

Ensure public components contain no private infrastructure details, secrets, research data, or proprietary components unintentionally.

Prepare appropriate licensing documentation and identify third-party license obligations.

Do not automatically publish repositories.

Do not assume ownership of any GitHub organization name, domain name, package namespace, or trademark until verified.

Document the use of AI-assisted development accurately.

Do not falsely imply that all code was manually authored.

The public portfolio should contain genuine working code and meaningful technical documentation, not just promotional material.

Prepare technical explanations that will help me understand and defend the architecture during engineering interviews.

Document significant engineering tradeoffs, rejected alternatives, infrastructure limitations, and measured results.

## 26. Testing and Validation

Testing is a mandatory part of development.

All application testing and associated runtime dependencies must execute inside Docker containers.

Implement comprehensive:

- Unit tests.
- Integration tests.
- End-to-end browser tests.
- API contract tests.
- Database tests.
- Protocol integration tests.
- Security tests.
- Cross-event isolation tests.
- Lifecycle tests.
- Accessibility tests.
- Responsive design tests.
- Performance tests.
- Regression tests.
- Container startup and health tests.
- Container lifecycle and recovery tests.

Use isolated test resources and databases.

Ensure running automated tests cannot accidentally modify or destroy development or production research environments.

### Required scenarios

Validate at minimum:

- Account registration and email verification.
- Event scheduling.
- Capacity reservation.
- Automatic event provisioning.
- Actual event container creation.
- Event-specific database creation.
- Event-specific network and storage creation.
- Concurrent event isolation.
- Device registration.
- Device credential revocation.
- Telemetry ingestion through supported protocols.
- Custom schema validation.
- Schema evolution.
- Duplicate messages.
- Delayed messages.
- Out-of-order messages.
- Offline batch uploads.
- Durable acknowledgement.
- Device grouping.
- Geofence entry and exit.
- Custom alerts.
- Historical playback.
- Research analytics.
- PDF report generation.
- Complete raw data export.
- Public and private event permissions.
- IP restrictions.
- Event expiration.
- Manual event destruction.
- Automatic container, network, and volume cleanup.
- Recovery after interrupted provisioning.
- Recovery after interrupted destruction.
- Application and database container restarts.
- Docker Engine or host restart recovery where testable.
- Server resource exhaustion handling.
- Public demo resource limits.
- Mobile usability.

Include adversarial tests for unauthorized cross-event access, expired credentials, malicious payloads, oversized requests, abusive enrollment, invalid map imports, and unauthorized administrative operations.

Verify that event teardown removes all intended event resources and does not affect neighboring events or persistent platform services.

Verify that unauthorized application requests cannot create arbitrary Docker containers or manipulate unrelated Docker resources.

### Docker-specific acceptance tests

Validate:

- A clean Compose startup.
- Correct container health checks.
- Database initialization.
- Containerized database migrations.
- Correct service discovery.
- Container restart recovery.
- Persistence of control-plane data.
- Persistence of active research data across expected container restarts.
- Event isolation.
- Safe resource cleanup.
- Production configuration validation.
- Image build reproducibility.
- Appropriate network exposure.
- Resource limit enforcement.
- Absence of required native application dependencies.

Document any test requiring a clean host, real production server, or additional permissions that cannot be exercised locally.

### Performance benchmarking

Use containerized benchmarking tools.

Simulate realistic workloads, including:

- 100 devices reporting every second.
- 100 devices reporting every five seconds.
- Multiple concurrent events.
- Simultaneous dashboard viewers.
- Large historical datasets.
- Concurrent report generation and export downloads.
- Sudden telemetry bursts.
- Offline devices reconnecting simultaneously.

Record:

- CPU consumption.
- Memory consumption.
- Per-container memory overhead.
- Per-event database overhead.
- Storage growth.
- Message throughput.
- Ingestion latency.
- Dashboard update latency.
- Queue depth.
- Error rates.
- Provisioning time.
- Destruction time.
- Export generation time.

Where possible, test under resource constraints representative of the intended DigitalOcean server.

Do not confuse local Mac Docker benchmarks with actual Ubuntu production server benchmarks.

Establish conservative, configurable default quotas based on measured results.

Document the environment, workload, hardware, software configuration, and methodology used for each benchmark.

Identify bottlenecks and optimize resource consumption before recommending higher capacity limits.

### Visual validation

Use browser automation to inspect the application at desktop, tablet, and mobile resolutions.

Run Playwright and its browser dependencies inside appropriate test containers.

Capture screenshots, review rendered layouts, identify visual defects, and correct them.

Test both light and dark themes.

Inspect complex interfaces including maps, telemetry charts, tables, timelines, dialogs, configuration wizards, and administrative dashboards.

Do not rely solely on successful compilation as evidence that the application works.

### Validation integrity

Do not modify tests merely to conceal implementation defects.

Do not fabricate benchmark results, test results, screenshots, or hardware compatibility claims.

Clearly distinguish passing tests, failing tests, skipped tests, and tests blocked by unavailable external dependencies.

## 27. Deployment and Operations

The application must support a straightforward Docker-based deployment to an existing Ubuntu VM on DigitalOcean.

Provide:

- Local development Docker Compose configuration.
- Production Docker Compose configuration.
- Multi-stage Dockerfiles.
- Environment variable templates.
- Containerized database migration jobs.
- Containerized database initialization.
- Reverse proxy configuration.
- Wildcard domain and TLS instructions.
- Firewall configuration.
- Ansible server setup.
- Terraform infrastructure definitions.
- GitHub Actions CI/CD configuration.
- Container health checks.
- Service restart policies.
- Resource limits.
- Log rotation.
- Monitoring configuration.
- Operational troubleshooting guides.
- Upgrade and rollback procedures.

Production deployment should not require extensive manual configuration.

### Server setup

The Ubuntu server setup should install or configure only essential infrastructure requirements, such as:

- Docker Engine.
- Docker Compose.
- SSH access.
- Firewall rules.
- Host operating system security updates.
- Essential administration utilities.

Do not install PostgreSQL, Redis, Node.js, Mosquitto, or other application services through apt or other host package managers.

Keep all application-specific runtime services in containers.

### Deployment configuration

Document how to configure:

- Production domain.
- Wildcard DNS records.
- Email provider.
- TLS certificates.
- Map providers.
- Administrative access.
- Server capacity.
- Data retention.
- Monitoring.
- Backup policies.
- Docker volumes and networks.
- Container resource limits.
- Production image versions.

Keep platform account and control-plane backups separate from disposable research environments.

Avoid undisclosed backups or snapshots containing research data beyond its retention policy.

Design for graceful service recovery following a VM restart.

Provide a documented method for deploying to an existing Ubuntu VM without requiring additional paid infrastructure.

Keep monitoring resource consumption appropriate for a small server.

### CI/CD

Configure GitHub Actions to validate the project and build container images.

Use containerized builds and test execution.

CI should include:

- Dependency validation.
- Linting.
- Type checking.
- Unit tests.
- Integration tests.
- Security scanning.
- Docker image builds.
- Compose configuration validation.

Where practical, include container image vulnerability scanning and software bill of materials generation.

Do not publish container images, deploy production workloads, or expose private artifacts without authorization.

### Cost controls

Do not enable automated paid infrastructure scaling.

Identify potential external costs, including:

- Email delivery.
- Domain registration.
- Bandwidth overages.
- Optional backups.
- Satellite imagery.
- Terrain data providers.
- Additional storage.

Keep third-party paid services optional wherever practical.

Do not make unsupported claims that the DigitalOcean monthly fee is the maximum possible operating cost.

Use quotas, admission control, and operational monitoring to minimize additional expenses.

## 28. Development Phases

Execute development in the following general order, adjusting when technically justified.

### Phase 0 — Docker Foundation

Before developing application features:

- Inspect the workspace.
- Verify Docker and Docker Compose availability.
- Establish the monorepo.
- Create the persistent project documentation.
- Establish the Docker-only architectural rules.
- Create the initial Dockerfiles.
- Create the root-level Compose configuration.
- Configure internal networking.
- Configure named volumes.
- Establish containerized PostgreSQL/PostGIS.
- Establish containerized Redis.
- Establish containerized development email.
- Establish the containerized frontend and backend development environments.
- Establish container-based dependency installation.
- Establish containerized migration and test commands.
- Validate clean startup and shutdown.
- Confirm that no application services require native host installations.

Begin application implementation only after this foundation is functional.

Do not solve Docker-related difficulties by reverting to native application installations.

### Phase 1 — Platform Foundation

Establish:

- Service architecture.
- Shared contracts.
- Authentication.
- Security foundation.
- Persistent control-plane database.
- CI/CD.
- Initial design system.
- Containerized application development workflow.

### Phase 2 — Event Orchestration

Implement:

- Event creation and scheduling.
- Capacity reservations.
- Lifecycle management.
- Isolated Docker environments.
- Automated container provisioning.
- Dedicated event databases.
- Event-specific volumes and networks.
- Dynamic event routing.
- Retention policies.
- Automatic destruction.
- Failure recovery.

### Phase 3 — IoT Communication

Implement:

- Device enrollment.
- REST ingestion.
- Shared telemetry processing pipeline.
- Containerized MQTT broker.
- MQTT and WebSocket adapters.
- Gateway integrations.
- Custom telemetry schemas.
- Durable ingestion.
- Offline batch processing.
- Device SDKs.
- Connection diagnostics.

### Phase 4 — Common Operating Picture

Implement:

- Live maps.
- Device management.
- Device groups.
- Geofences.
- Alert engine.
- Telemetry inspector.
- Operational dashboard.
- Geographic tools and overlays.
- Responsive map interfaces.

### Phase 5 — Research Tools

Implement:

- Historical playback.
- Statistical and geospatial analytics.
- Containerized report generation.
- Complete research exports.
- Annotations.
- Reusable event templates.

### Phase 6 — Simulation

Implement:

- Containerized device simulator.
- Reproducible research scenarios.
- Device integration examples.
- Fault simulation.
- Public interactive demonstrations.

### Phase 7 — Commercial Experience

Implement:

- Public landing page.
- Complete Conspectus branding.
- Professional visual identity.
- Guided onboarding.
- Mobile PWA.
- Feedback mechanism.
- Administration dashboard.
- System status page.
- Public-facing documentation.
- Portfolio presentation.

### Phase 8 — Production Readiness

Complete:

- Security reviews.
- Comprehensive automated testing.
- Containerized benchmarking.
- Performance optimization.
- Production container image optimization.
- Deployment automation.
- Operational documentation.
- Regression validation.
- Accessibility validation.
- Visual review.
- Docker-only compliance verification.
- Final product integration.

Complete each phase's acceptance criteria before marking it complete.

Continue automatically into subsequent phases.

Do not require my approval between phases.

If a specific feature is blocked by an external dependency, document it, implement an appropriate containerized local alternative if possible, and continue with independent work.

## 29. Explicitly Excluded Features

Do not implement the following during the initial release:

- Payment processing.
- Stripe integration.
- Paid subscription management.
- AI-generated research analysis.
- LLM integrations.
- Two-way device command and control.
- Remote firmware updates.
- Arbitrary user-executed processing plugins.
- CoAP.
- Native mobile applications.
- Kubernetes deployment.
- Automatic cloud resource purchasing.
- Unlimited free resource consumption.
- Mandatory externally hosted databases.
- Native host application installations.

Two-way device communication, longer studies, enterprise integrations, extended retention, and custom processing may become future commercial capabilities.

Maintain extensibility where reasonable, but do not implement speculative enterprise functionality.

Do not expand the project beyond the agreed scope at the expense of completing and validating the core product.

## 30. Definition of Done

Conspectus is considered ready for my integrated review when a researcher can independently:

1. Create an account.
2. Schedule and reserve an experiment.
3. Receive an automatically provisioned, isolated Docker research environment.
4. Configure custom telemetry fields.
5. Register physical or simulated IoT devices.
6. Successfully ingest telemetry.
7. Monitor devices through a live COP.
8. Configure groups, geofences, and alerts.
9. Conduct a simulated complete research event.
10. Replay historical activity.
11. Analyze research data.
12. Generate a professional research report.
13. Export all research telemetry and configuration.
14. Have the event automatically expire and its research infrastructure destroyed.

The application must also demonstrate:

- Functional event isolation.
- Secure authentication.
- Reliable telemetry ingestion.
- Measured resource consumption.
- Capacity management.
- Automated lifecycle recovery.
- Responsive desktop and mobile interfaces.
- A functional public demonstration.
- Comprehensive technical documentation.
- Reproducible Docker-only local deployment.
- Production Docker deployment preparation.
- A professional and consistent Conspectus brand identity.
- No required native application runtime installations.

The product should feel like an integrated commercial application rather than a collection of disconnected technical demonstrations.

Run a complete simulated event lifecycle, from initial registration through automatic data destruction, as part of final acceptance testing.

Verify the actual creation and removal of event containers, networks, databases, and storage resources.

## 31. Final Handoff

Once development and validation are complete, provide a consolidated handoff containing:

- Implemented functionality.
- Architecture overview.
- Docker architecture overview.
- Significant technical decisions and tradeoffs.
- Repository structure.
- Instructions to run the complete application locally.
- Exact Docker Compose startup commands.
- Required environment configuration.
- Instructions to access the researcher dashboard, administrator dashboard, and demonstration.
- Development authentication instructions.
- Automated test results.
- Performance benchmark results.
- Security validation results.
- Screenshots.
- Container resource consumption.
- Known limitations.
- Outstanding defects or incomplete features.
- External credentials and dependencies required.
- DigitalOcean deployment instructions.
- Recommended initial production resource quotas.
- Manual acceptance testing checklist.
- Public GitHub publication recommendations.
- Suggested production launch checklist.

Clearly distinguish verified functionality from untested assumptions.

Include an engineering overview explaining:

- Why the selected architecture was chosen.
- Why the platform uses Docker.
- How the individual services communicate.
- How event provisioning works.
- How Docker resources are isolated.
- How data isolation works.
- How telemetry is processed.
- How durable ingestion is implemented.
- How resource scheduling works.
- How event data is destroyed.
- How the architecture could scale in the future.
- What limitations remain with the single-server deployment model.

This documentation should be useful both for operating the platform and discussing it during technical interviews.

If session or usage limits interrupt development, leave the repository in a coherent state with updated progress documentation so the next session can immediately resume without repeating completed work.

Do not stop merely because an initial MVP is functional.

Continue through the agreed product scope, testing, documentation, and production preparation.

My role is to review and provide product feedback after the integrated application is ready.

Your role is to independently execute the engineering work.

## 32. Begin Implementation

Start by:

1. Inspecting the current workspace.
2. Verifying Docker availability.
3. Establishing the persistent project documentation.
4. Recording the mandatory Docker-only requirement.
5. Creating the containerized development foundation.
6. Making and documenting the initial architecture decisions.
7. Validating container startup and service communication.
8. Immediately proceeding through the remaining development phases.

Do not stop after presenting an architecture proposal.

Do not install application dependencies directly on my computer.

Do not require manual implementation work from me.

Build, test, validate, troubleshoot, and document the application autonomously within the established requirements.

**Build Conspectus as a real commercial product, entirely containerized.**

**Observe. Analyze. Discover.**