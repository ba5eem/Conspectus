# ADR 0019: Platform administration: config-defined operators, metadata-only views, predefined audited operations

Status: accepted (2026-12-01)

## Context
§21 asks for a separate, secure administration dashboard for the platform operator. It should show event states, devices, ingestion rates, CPU, memory, disk and network, queue depth, container and database consumption, capacity, health, feedback, audit logs and deletion status. Controls should include pausing registrations and event creation, capacity limits, quotas, reservations, maintenance mode, suspending accounts, and retrying failed provisioning and destruction. It also requires:
- no routine access to private research telemetry
- least privilege and audited actions
- clear diagnostics without payloads or credentials
- that it doesn't become an unrestricted Docker management interface: only predefined operations

## Decision
- **Who is an operator:** emails listed in `PLATFORM_ADMIN_EMAILS` (deployment configuration). Operators sign in with the normal passwordless flow. There's no UI to grant platform admin, so a compromised account can't escalate others.
  - Admin routes (`/api/admin/*`) return **404** to everyone else, so the surface isn't discoverable.
  - Operators are **not** members of events, and nothing under `/api/admin` reads telemetry, payloads, schemas or credentials.
- **Overview, metadata only:**
  - events with owner, state, window, attempts and last error
  - per live event, counts only: registered and reporting devices, backlog, messages, queued jobs, database size
  - capacity in use, persistent connections (MQTT, WebSocket, dashboards), and ingestion per minute for the last hour (Redis counters incremented by the ingestion core, counts only)
  - health of the control DB, Redis and orchestrator; recent deletion receipts
- **Resources:** the orchestrator, the only service with the Docker socket, serves a **read-only `/stats`** endpoint with fixed reads:
  - per-container CPU, memory and network for Conspectus-labelled containers only
  - image and volume sizes; VM disk through `statfs`
  - It's protected by a bearer token derived from the master key (HMAC), so no new secret is needed. There are no Docker write operations behind it.
- **Settings (`platform_settings`):** pause registrations (new emails get a notice email instead of a code, with the same response either way to avoid account enumeration; invited collaborators can still join), pause event creation, maintenance mode with a message, a global concurrent-event override, and a per-owner event quota.
  - **Maintenance mode** returns 503 for researcher dashboards and APIs. Sign-in, the operator, public pages and **device ingestion keep working**, so no telemetry is lost.
- **Operations (predefined, audited `admin.*`):**
  - suspend or unsuspend accounts (sessions end, sign-in refused; operators can't be suspended)
  - retry failed provisioning (failed back to scheduled, only within the event window)
  - retry a stuck destruction (clears the lease)
  - remove an event or cancel a reservation, with a reason emailed to the owner (the normal destruction path, deletion receipt included)
- **Audit log:** every admin action and settings change, with actor, before and after values, viewable and filterable.

## Infrastructure access versus application privacy
The application enforces that operators can't read research data **through Conspectus**. People with shell or Docker access to the server (for example whoever runs the Azure VM) can technically read any container's data. That's outside what the application can prevent, and it's documented in SECURITY.md. Reducing it is a matter of host access controls, not app features.

## Consequences
- Feedback and bug reports join the dashboard with S13.
- Resource numbers are snapshots (refreshed every 10 s in the UI, cached 5 s in the orchestrator). There's no time-series history; Prometheus and Grafana are a separate stretch item.
