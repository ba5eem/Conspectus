# ADR 0042: Free, no pricing

Status: accepted (2026-12-04). Supersedes the pricing parts of ADR 0034 and the "commercial navigation" note in ADR 0039.

## Context

The specification described Conspectus as a commercial product launched as a free public beta, with paid tiers (Professional, Enterprise) shown as "coming soon" on a `/pricing` page (SPEC §4, ADR 0034). The owner decided on 2026-12-04:

> Built for people. Not profit. Free forever. No ads. No tracking. No subscriptions. No in-app purchases. — Cyclebyte

Wording (owner, later the same day): the product says **"free"** or **"free to use"**, never "free forever", so it makes no promise about the future.

Limits still exist, because one small server is shared by every researcher, but nothing about Conspectus involves prices or money.

## Decision

- **No prices, plans, paid tiers or payments anywhere** in the product, the website or the iPhone app. No "coming soon" offers.
- `/pricing` is replaced by **`/free`** ("Free to use"): the promise, and the fair limits every account gets (devices, reporting rate, live time, storage, exports). `/pricing` answers `301` to `/free` so old links keep working. Navigation and the footer say "Free"; the home page shows the promise.
- **Tiers stay as a limits mechanism only.** `professional` and `enterprise` are removed from the code and from the `events.tier` constraint (control migration 0014). `free` is labelled "Standard limits"; `demo` and the operator-only `internal` are unchanged.
- Limit refusals link to the limits page instead of pricing. The API field `limits.pricingUrl` is renamed **`limitsUrl`**, as is the detail on `tier_limit` errors. Error codes (`beta_limit`, `tier_limit`, `reporting_interval`) are unchanged so device clients keep working.
- User-facing "free beta" wording becomes "free" or "standard limits": a free beta implies a paid product later. The Terms keep the honest statements that matter (no availability commitment, the service may change).
- Hosting costs remain in operator documents (DEPLOYMENT.md), which describe running the server, not the product.

## Consequences

- API clients that read `pricingUrl` must read `limitsUrl`. The website is the only known client of that field.
- Raising limits later means raising them for everyone, as capacity allows.
