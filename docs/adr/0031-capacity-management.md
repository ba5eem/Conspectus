# ADR 0031: Capacity management and scheduling

**Status:** accepted (S25, 2026-12-02). Builds on admission control (M1), S12 operator settings and S20 basic rate limits.

## Context

SPEC §20 asks for capacity-aware allowances (higher rates when few events run), reserved vs opportunistic capacity vs emergency throttling, never silently reducing an existing reservation, storage quotas that don't rely on Docker volumes, and advance reservations with a calendar, confirmation, cancellation, alternatives, a waiting list and abuse prevention, all on a fixed budget.

## Decisions

- **Admission stays the source of truth.** An event's whole lifecycle window (preflight → post-event) holds one of the platform's environments; overlap counting is serialized under an advisory lock. Reservations that were cancelled before provisioning stop holding capacity at once (destroy requested and never provisioned).
- **Three ingestion tiers per event** (`apps/api/src/capacity.ts`), evaluated in the shared limiter for every protocol:
  - *Reserved*: expected devices × reports per 10 s × 1.5 (floor 50, cap 3000). It is derived from the reservation itself, so another researcher's event can never reduce it.
  - *Opportunistic*: up to the hard cap while live events < the concurrency limit; it disappears when the platform is full.
  - *Protection*: if this event's processing backlog passes 50 000 messages, it's held to its reserved rate; past 200 000, or with < 5 % host disk free, ingestion pauses with 503 + `Retry-After` (devices keep buffering).

  The tier and reason are reported to researchers (`GET /api/events/:id/capacity`, Overview panel) and in 429 bodies.
- **Storage quota per event** (`EVENT_STORAGE_QUOTA_MB`, default 4096) on `pg_database_size`, checked (cached 60 s) before storing; 507 when exceeded. The default is provisional until S27 measures bytes per message.
- **Scheduling**: `GET /api/capacity/calendar` (per-day counts only, no event details), alternatives on refusal (candidate starts are the moments capacity frees, i.e. existing windows' ends, checked in memory), confirmation and cancellation emails, `POST /api/events/:id/cancel` for scheduled events, operator reservations view.
- **Waiting list offers rather than holds.** A matcher (single runner, 60 s in production) emails the first waiting researcher when a window becomes admissible and marks the entry offered for 24 h. It reserves nothing, so capacity is never held for someone who doesn't return. Overlapping open offers count as tentative so one slot isn't offered twice.
- **Abuse limits**: bookings at most 90 days ahead, at most 3 future reservations per account, and new reservations paused after 5 cancellations in 30 days; at most 3 active waiting-list entries. Report, archive and analytics requests are rate-limited per event per hour, on top of one-at-a-time execution in the event worker.

## Consequences

The limits are configuration (`compose.yaml`, `.env.example`) and are revisited with S27's measurements. Tests: `integration/capacity.test.ts` (5), plus the S20 limits tests.
