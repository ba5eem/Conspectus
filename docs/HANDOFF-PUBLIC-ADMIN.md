# Handoff: "public and admin" (S11–S14)

Date: 2026-12-01 · Owner-selected group, scope check agreed ("do all four") · Four PRs, each merged on green CI.

| Part | What | Handoff | ADR |
|---|---|---|---|
| S11 | Public read-only events (owner-chosen disclosure), dashboard and ingestion IP/CIDR allowlists on every surface, MQTT PROXY protocol | [S11](HANDOFF-S11-PUBLIC-EVENTS.md) | [0018](adr/0018-public-events-and-ip-allowlists.md) |
| S12 | Platform admin dashboard: metadata-only overview, read-only resource stats, settings (pauses, maintenance, capacity, quota), suspensions, retries, removal, audit | [S12](HANDOFF-S12-ADMIN.md) | [0019](adr/0019-platform-administration.md) |
| S13 | Public status page (self-measured, no internals, operator notices) and consented beta feedback with operator triage | [S13](HANDOFF-S13-STATUS-FEEDBACK.md) | [0020](adr/0020-status-page-and-feedback.md) |
| S14 | Public live demo: four synthetic scenarios as shared isolated stacks on the genuine ingestion pipeline, outside researcher capacity; Launch live demo, viewer with replay | this document | [0021](adr/0021-public-demo.md) |

## S14 in practice

1. Sign in as an operator (`PLATFORM_ADMIN_EMAILS`), open **Admin → Settings**, tick **Public live demo** and choose scenarios (start with `drones`).
2. Within about a minute the stack is provisioned and telemetry flows. The landing page's **Launch live demo** opens `/demo`.
3. Untick to stop: the demo events are destroyed with normal receipts.

Tests: `tests/unit/demo.test.ts` (scenarios valid, bounded, continuous, deterministic) and `tests/integration/demo.test.ts` (offline by default; real event provisioned and fed; anonymous read-only views of state, meta and tracks; no tokens; researcher capacity unaffected; system account can't sign in; disabling destroys). Playwright: the landing page through the drone viewer and its replay.

## Limitations

- Demo stacks run inside the same 4 GB budget. Keep one or two scenarios enabled on the target server.
- The demo is the same for every visitor (no per-visitor interaction, by design).
- Things that need the owner, and none of them were done: production deployment on Azure, the DNS zone delegation and identity, SMTP credentials.
