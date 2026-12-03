# Conspectus

**Observe. Analyze. Discover.**

Temporary, isolated common operating pictures for IoT field research. A researcher books an event; at the scheduled time Conspectus provisions a **dedicated, isolated environment** for it (its own PostGIS database, processing worker, private network, volume and credentials), devices stream telemetry into it over REST, WebSocket, MQTT or LoRaWAN, and the team watches a live map with alerts, playback and analytics. When the event ends, the researcher downloads a complete archive and the whole environment is **destroyed**, with a signed deletion receipt listing every resource whose removal was verified.

**Live:** <https://conspectus.cyclebyte.dev> (researcher sign-ups and the public demo open soon) · **Status:** feature-complete against the [specification](docs/SPEC.md); final validation in progress ([PROGRESS.md](PROGRESS.md)).

![Live operating picture](docs/screenshots/desktop-dark-event-map-map.jpg)

| | |
|---|---|
| ![Dashboard](docs/screenshots/desktop-light-dashboard.jpg) | ![Event overview](docs/screenshots/desktop-dark-event-overview.jpg) |
| ![Alerts on a tablet](docs/screenshots/tablet-light-event-alerts.jpg) | ![Landing page](docs/screenshots/desktop-light-landing.jpg) |

## What it does

- **Events with a lifecycle:** scheduling with admission control and a calendar, preflight (test data that can be cleared), live, post-event, automatic destruction at expiry, signed deletion receipts that verify offline.
- **Ingestion that doesn't lose data:** REST (acknowledged after commit, idempotent on `message_id`, batches, out-of-order safe), WebSocket, an embedded MQTT broker (QoS 1 PUBACK only after commit), The Things Stack and ChirpStack webhooks. Per-device tokens, enrollment tokens and QR provisioning.
- **Custom telemetry schemas** with semantic mapping (position, altitude, battery…), versioned and editable while live.
- **Common operating picture:** MapLibre map with clustering, 3D terrain, geofence drawing and imports, device panels, live push to every open dashboard.
- **Alert engine:** threshold, condition, offline, dwell and proximity rules with severity, persistence, cooldown, acknowledge and resolve.
- **Research output:** historical playback, analytics with stated methods and limitations, PDF reports, and a complete archive (JSON Lines with original payloads, CSV, Parquet, GeoJSON, schemas, alerts, report, manifest with SHA-256).
- **Collaboration and operations:** owner/administrator/observer roles, public read-only event pages, IP allowlists, a platform admin dashboard, status page, feedback, Prometheus and Grafana, a public live demo, templates, an installable app.
- **Device tooling:** a simulator (CLI and in-app), Python and JavaScript SDKs, and examples for cURL, MQTT, ESP32, Arduino and Raspberry Pi.

## Architecture

The API never talks to Docker. It records desired state in the control database; the **orchestrator**, the only service with the Docker socket, moves events through their lifecycle and creates or destroys their stacks.

```mermaid
flowchart TB
  devices["Devices · gateways · simulator"]
  browsers["Researchers · public visitors"]
  subgraph host["One Docker host"]
    traefik["Traefik<br/>TLS · wildcard cert · no Docker socket"]
    subgraph control["Control plane (conspectus_control network)"]
      api["API (Fastify)<br/>REST · WebSocket · MQTT broker · live push · SPA"]
      orch["Orchestrator<br/>lifecycle · provisioning · teardown · reconcile"]
      cdb[("Control Postgres<br/>users · events · encrypted credentials · receipts")]
      valkey[("Valkey<br/>rate limits · wake-ups")]
    end
    subgraph ev1["Event stack (internal network, no egress)"]
      edb1[("PostGIS<br/>own volume + credentials")]
      w1["Worker<br/>normalize · alerts · analytics · reports · archive"]
    end
    sock[["Docker Engine"]]
  end
  devices -- "HTTPS · WSS · MQTTS :8883" --> traefik
  browsers -- HTTPS --> traefik
  traefik --> api
  api --> cdb
  api --> valkey
  api -- "attached per event" --> edb1
  w1 --> edb1
  orch --> cdb
  orch -- "only socket holder" --> sock
  sock -. "creates / destroys" .-> ev1
```

### Event lifecycle

```mermaid
stateDiagram-v2
  [*] --> scheduled: book (admission control)
  scheduled --> provisioning: preflight start
  provisioning --> preflight: stack healthy
  preflight --> active: start time
  active --> post_event: end time
  post_event --> destroying: retention over (expiry)
  active --> destroying: owner destroys early
  scheduled --> destroying: cancel
  provisioning --> failed
  failed --> destroying: operator retry / remove
  destroying --> destroyed: every removal verified, receipt signed
  destroyed --> [*]
```

State changes are compare-and-set with leases, so a restarted or duplicated orchestrator can't double-provision or resurrect a destroyed event; reconciliation removes labelled resources that no live event owns. Details: [ARCHITECTURE.md](ARCHITECTURE.md), [ADR 0002](docs/adr/0002-event-isolation-and-orchestration.md).

### Deployment

```mermaid
flowchart LR
  sq["Squarespace DNS<br/>cyclebyte.dev"] -- "NS: conspectus" --> dodns["DigitalOcean DNS<br/>@ and * → Droplet<br/>Resend DKIM/SPF"]
  le["Let's Encrypt"] -- "DNS-01 wildcard" --> dodns
  subgraph droplet["DigitalOcean Droplet · 1 vCPU · 2 GiB · 70 GB"]
    ufw["ufw: 80 · 443 · 8883 · SSH rate-limited"]
    stack["compose.production.yaml<br/>runtime image · secrets in .env.production (600)"]
    bk["daily control-plane backup<br/>(research data never backed up)"]
  end
  dodns --> droplet
  stack -- "SMTP 587 STARTTLS" --> resend["Resend"]
```

Runbook: [DEPLOYMENT.md](DEPLOYMENT.md). Infrastructure as code: [Terraform](infrastructure/terraform/) (plan-only for automation) and [Ansible](infrastructure/ansible/). Decisions: [ADR 0037](docs/adr/0037-azure-deployment-preparation.md), [ADR 0038](docs/adr/0038-digitalocean-single-droplet.md).

## Measured, not assumed

All numbers come from the benchmark and test suites in this repository. Unless marked otherwise they were measured on the development machine (Apple Silicon Mac, Docker capped at 4 GB), not on the production Droplet; see [TESTING.md](TESTING.md) for method and raw tables.

| What | Result |
|---|---|
| Provision an isolated event stack (network, volume, PostGIS, worker, migrations, health) | 1.5–3.7 s typical; disk-bound under I/O contention (root cause in [ADR 0033](docs/adr/0033-benchmarks-and-capacity-defaults.md)) |
| Tear it down and verify every removal | 0.3–2.9 s |
| Memory per event stack | ~145 MiB idle (DB ~112, worker ~30) |
| Control plane idle | ~165 MiB (API 57, orchestrator 50, Postgres 27, Traefik 20, Valkey 10) |
| 100 devices every second, with 20 live dashboards | 18,001 / 18,001 stored, ingest p99 17 ms, dashboard p95 213 ms |
| WebSocket reconnect storm (100 devices offline 60 s, then flush) | 11,800 / 11,800 stored, 0 server errors |
| Full free-tier event: 100 devices × 72 h at 10 s | 2.59 M readings, 1.72 GB; analytics 60 s, PDF report 60 s, complete archive 530 s (217 MiB) with live ingestion p99 37 ms ([ADR 0035](docs/adr/0035-background-jobs-at-full-scale.md)) |
| Browser map, 100 live devices | 36 fps with live updates, stable heap |
| Production image build on the Droplet *(DigitalOcean)* | 2 min 9 s |
| Live acceptance on the Droplet: full lifecycle over the public URL *(DigitalOcean)* | 19/19 checks; provisioning 8.5 s, verified teardown 0.55 s |

## Security model

- **Isolation by construction:** one database container, network (internal, no egress), volume and credential set per event; device tokens are scoped to one event's database; non-members get 404.
- **Least privilege:** only the orchestrator holds the Docker socket, and no user input reaches image, command, mount, environment or network options; event containers run unprivileged with capabilities dropped and memory/PID limits.
- **Data handling:** passwordless sign-in with hashed single-use codes; tokens and sessions stored hashed; event DB credentials encrypted (AES-256-GCM); no payloads, tokens or codes in logs (tested); research data is never backed up beyond its event.
- **Verified deletion:** receipts list each removal that was checked and are Ed25519-signed; they don't claim forensic erasure.
- **Tested adversarially:** prototype pollution, hostile and deeply nested JSON, oversized bodies and frames, spreadsheet formulas, invalid imports, log hygiene. That suite found and fixed a real crash.
- **Supply chain:** `npm audit` 0; Trivy on the production image 0 HIGH/CRITICAL; CycloneDX SBOM; gitleaks in CI.

[SECURITY.md](SECURITY.md) · [Threat model](docs/THREAT-MODEL.md) · [ADR 0036](docs/adr/0036-security-hardening.md)

## Stack

TypeScript on Node 24 (type stripping, no build step for services) · Fastify · Aedes (MQTT) · PostgreSQL 17 + PostGIS (one per event) · Valkey · React 19 + Vite + MapLibre GL · pdfkit · Traefik v3 · Docker Compose · Vitest, Playwright, k6 · Prometheus, Grafana · Terraform, Ansible · DigitalOcean · Resend.

Everything runs in containers, including installs, builds and tests ([ADR 0001](docs/adr/0001-docker-only.md)).

## Run it locally

Requirements: Docker with Compose v2, and Git. Nothing else on the host.

```bash
docker compose up --build -d          # app: http://conspectus.localhost:8080 · dev inbox: http://localhost:8025
docker compose run --rm test          # full test suite (277 tests)
docker compose --profile e2e run --rm e2e       # browser tests
docker compose --profile sim run --rm simulator --help
docker compose down                   # stop; scripts/cleanup.sh removes every Conspectus resource
```

More commands: [AGENTS.md](AGENTS.md).

## Packages

Self-contained folders, each with its own README, license and Docker usage, ready to be split into their own repositories ([docs/PACKAGES.md](docs/PACKAGES.md)):

| Folder | What |
|---|---|
| [`sdk/python`](sdk/python/) | Python SDK: buffering to SQLite, retries, HTTP and optional MQTT |
| [`sdk/javascript`](sdk/javascript/) | JavaScript SDK: HTTP, WebSocket and MQTT; file or localStorage buffering |
| [`services/simulator`](services/simulator/) | Device simulator: scenarios, protocols, deterministic seeds |
| [`examples`](examples/) | cURL, MQTT, ESP32, Arduino, Raspberry Pi, payload samples (labelled by validation level) |

## How it was built

Conspectus was built by its owner with **Claude Code** (an AI coding agent) doing most of the implementation, in milestones defined by a written [specification](docs/SPEC.md) and an owner-maintained decisions section (§0). Ground rules the agent worked under: everything in Docker, tests before claims, measured numbers labelled with where they came from, an ADR for every significant decision (39 so far), a scope check before anything large, and no deployment, publishing or credentials without the owner. The engineering story, including what went wrong, is in the [case study](docs/CASE-STUDY.md).

## Docs

On the website: [engineering](https://conspectus.cyclebyte.dev/engineering) · [technology](https://conspectus.cyclebyte.dev/technology) · [benchmarks](https://conspectus.cyclebyte.dev/benchmarks) · [security](https://conspectus.cyclebyte.dev/security) · [developer docs](https://conspectus.cyclebyte.dev/docs).

[Product](PRODUCT.md) · [Architecture](ARCHITECTURE.md) · [Testing](TESTING.md) · [Security](SECURITY.md) · [Threat model](docs/THREAT-MODEL.md) · [Deployment](DEPLOYMENT.md) · [Backups](docs/BACKUPS.md) · [Secrets](docs/SECRETS.md) · [ADRs](docs/adr/) · [Roadmap](ROADMAP.md) · [Traceability](docs/TRACEABILITY.md) · [Case study](docs/CASE-STUDY.md) · [Packages](docs/PACKAGES.md)

## License

Apache-2.0. See [LICENSE](LICENSE), [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
