# Case study: building Conspectus

A temporary, isolated IoT research platform, built in milestones by one owner with an AI coding agent (Claude Code) doing most of the implementation. This document tells the engineering story: the problem, the decisions that shaped the system, the things that went wrong and how they were found, and what I'd do differently. It ends with questions an interviewer might ask, with short answers.

## The problem

Field researchers (drone trials, environmental sensing, search-and-rescue exercises) need a shared live map of their devices for a few days, then their data, then nothing left behind. General IoT platforms are long-lived, multi-tenant and keep data indefinitely. Conspectus inverts that: every research event gets its own environment that exists only for the event's window and is destroyed with proof.

Constraints that drove almost every decision:

- **Isolation and deletion are the product.** Researchers must be able to trust that their data isn't mixed with anyone else's and is really gone afterwards.
- **Tiny budget.** Production started as a 2 vCPU / 4 GB VM target and ended as a $16/month Droplet (1 vCPU / 2 GiB).
- **Docker-only development on an 8 GB laptop**, with Docker capped at 4 GB.
- **A public repository** from the first commit: no secrets, no infrastructure details.

## Key decisions

### 1. A real container stack per event, not a shared database

The specification allowed a fallback (one shared PostGIS with a database per event) if dedicated containers didn't fit. Measurement settled it early: an event stack (PostGIS ~112 MiB, worker ~30 MiB) fits twice beside the control plane on the original target, so each event got its own PostGIS container, worker, internal network with no egress, volume and credentials ([ADR 0007](adr/0007-capacity-dedicated-containers-confirmed.md)). Deletion becomes simple and verifiable: remove four Docker resources and check that each one returns 404. The deletion receipt lists exactly those checks and is Ed25519-signed so it can be verified offline.

### 2. The API never touches Docker

The API writes desired state to the control database; a separate orchestrator, the only process with the Docker socket, drives a state machine with compare-and-set transitions and leases ([ADR 0002](adr/0002-event-isolation-and-orchestration.md)). Benefits: the internet-facing service can't be used to reach the Docker socket; work survives restarts and duplicate workers; and a reconcile loop can always repair drift by removing labelled resources that no live event owns. The costs are some latency (polling plus Redis wake-ups) and a more careful mental model.

### 3. One ingestion core, acknowledged only after commit

REST, WebSocket, MQTT and LoRaWAN all call the same `ingest-core.ts`. A device's acknowledgement (HTTP 200, WebSocket ack frame, MQTT PUBACK) is sent only after the event database committed the batch, and `(device, message_id)` is unique, so retries are safe and nothing acknowledged is lost ([ADR 0003](adr/0003-durable-rest-ingestion.md), [0008](adr/0008-mqtt-ingestion.md), [0009](adr/0009-websocket-ingestion.md)). The MQTT broker is embedded in the API so its publish hook can await the commit before PUBACK, which a separate broker couldn't do without a bridge.

### 4. One wildcard certificate, no per-event routing

Every host goes to the API, which maps `<slug>.conspectus.cyclebyte.dev` to an event itself ([ADR 0011](adr/0011-traefik-routing-and-tls.md)). Creating an event needs no DNS record, route or certificate, and event hosts serve only ingestion (everything else is 404), so a session cookie never reaches them.

### 5. Measure before tuning, and label where numbers came from

Every capacity default comes from the k6 benchmark suite ([ADR 0033](adr/0033-benchmarks-and-capacity-defaults.md)), and every number in the docs says whether it was measured on the laptop or on the server.

## What went wrong, and how it was found

### Slow provisioning that "fixed itself" with longer timeouts

Early on, lifecycle tests sometimes failed because provisioning took 30–83 s instead of 4–7 s, and the first reaction was to raise test timeouts. That was the wrong fix, so the gap analysis made it a milestone: find the cause or stop raising timeouts. Controlled trials under CPU, memory, ingestion and disk load showed CPU and memory barely mattered; **two fsync-heavy disk writers** pushed `initdb` alone to 17 s and provisioning to 24–53 s. Provisioning is disk-bound. The fixes that were in our control (polling latency, starting the worker in parallel) took typical provisioning from 4.9 s to 1.5–3.7 s; the rest is documented as a property of the host's disk.

### A full-size event broke the background jobs

The free tier allows 100 devices for 72 hours at one reading every 10 s, about 2.6 million readings. Building that event and running analytics, the PDF report and the archive on it found a chain of out-of-memory kills ([ADR 0035](adr/0035-background-jobs-at-full-scale.md)): worker migrations left an 81 MiB database backend alive for the worker's lifetime; a convex hull of every position computed inside PostGIS ran out of memory by itself; a 150,000-point report figure overflowed the call stack; full sorts for ordered exports. The fixes were structural rather than bigger limits: short-lived connections per heavy job, one heavy job at a time, a streaming hull computed in the worker, a point budget for figures, and an index so exports don't sort. Memory and CPU limits stayed the same. Result: analytics 60 s, report 60 s, archive 530 s, with live ingestion p99 at 37 ms throughout.

### The adversarial suite found a real crash

The security milestone added tests that send hostile input to every untrusted surface. A JSON payload nested about 20,000 levels deep passed the parser, failed validation, and then crashed the API with a stack overflow while being stored in the rejected-messages table: a 500 instead of a 400, on every protocol. Messages nested more than 32 levels are now refused with an iterative depth check, and the rejected-message store never keeps such a body. The same review found that spreadsheet formula neutralization exempted `-2+3`.

### Production found three things the laptop couldn't

The production stack had been booted locally with a throwaway certificate and passed 13 checks. The real Droplet still found:

- **Only the apex certificate was issued.** A router-level `tls` block in Traefik replaces the entrypoint's domain list, and Traefik can't derive names from a `HostRegexp`, so the wildcard was never requested and every event subdomain was refused. The local test used a static certificate, which hid it.
- **The wildcard challenge kept timing out.** The apex and wildcard challenges share one TXT record name; the ACME client's propagation check kept missing the second value, through public resolvers and then even through the authoritative servers. It is now disabled in favour of a fixed delay, and Let's Encrypt validates against the authoritative servers itself.
- **Valkey wouldn't start with every capability dropped** (its entrypoint switches users); the local production boot caught this one before deployment.

Operations had its own lessons. Changing the whole domain's name servers instead of adding NS records for the subdomain took every other `cyclebyte.dev` record offline until it was reverted. The firewall's SSH rate limit locked out a connection-per-task Ansible run. The development machine's Docker daemon died mid-test under memory pressure, and a later browser-test failure turned out to be the app's own disk protection pausing ingestion at 5 % free disk: correct behaviour, wrong environment.

## Working with an AI coding agent

What made it work:

- **A written specification with an owner decisions section that overrides everything else**, kept current as decisions changed (hosting moved from DigitalOcean to Azure and back, Excel export removed, a 10-second reporting limit for the free tier).
- **Milestones with acceptance criteria and a scope-check rule**: before anything outside the milestone or larger than about three days, the agent stops and asks.
- **Hard rules the agent couldn't negotiate**: Docker-only, no deployment or publishing without the owner, no secrets typed by the agent (the owner enters tokens on the server at a hidden prompt), cleanup limited to labelled resources.
- **Evidence over claims**: nothing is called tested unless the test ran; failures, skips and flaky runs are reported with their cause; numbers carry where they were measured.
- **An ADR for every significant decision** (38), so the reasoning survives context limits and session restarts, plus a progress log written before long-running steps.

What needed care: the agent's first fix for a symptom was sometimes the wrong one (raising timeouts), which the gap analysis turned into explicit root-cause work; long sessions get interrupted, so small commits and the progress log mattered; and anything touching real infrastructure (DNS, certificates, SSH) went slower and needed the owner in the loop.

## What I'd do differently

- **Benchmark at full size from the start.** The full free-tier event found more defects than any single feature milestone.
- **Get onto real infrastructure earlier**, even a throwaway server: the wildcard certificate issue was invisible locally.
- **Make CI checks required on `main` from day one**, so auto-merge and branch protection work without extra steps.
- **Consider rootless Docker or a validating socket proxy** for the orchestrator before opening to the public ([ADR 0036](adr/0036-security-hardening.md)).

## Questions an interviewer might ask

**Why not Kubernetes?** The capacity target is one or two events on one small server. Compose plus a purpose-built orchestrator gives per-event isolation, verified teardown and recovery in about 700 lines, with memory to spare for the events themselves.

**How do you know data isn't lost?** Acknowledgements are sent only after commit, message IDs are unique per device, and the tests cover duplicates, out-of-order data, reconnect storms (11,800 / 11,800 stored) and orchestrator crashes mid-provisioning and mid-destruction.

**What stops one event reading another's data?** Separate database containers and credentials, internal networks without egress, device tokens stored in each event's own database, a single server-side access check on every route, and an isolation test that tries it.

**What's the biggest remaining risk?** The orchestrator's Docker socket access is root-equivalent on the host. It's mitigated (no ingress, no user input reaches Docker options, read-only and capability-dropped) and documented, with stronger options recorded in ADR 0036.

**What would you change for 100× the users?** Move event stacks to a pool of hosts (the orchestrator already works from desired state, so it would gain a placement step), put a managed Postgres under the control plane, and add a message queue in front of event databases for burst absorption.
