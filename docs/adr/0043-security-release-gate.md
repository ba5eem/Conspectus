# ADR 0043: Security release gate

Status: accepted (2026-12-07). Amends ADR 0036 (CI ran the scans report-only). Resolves audit finding CX-13 (#68).

## Context

CI ran `scripts/security-scan.sh` with `STRICT=0`, the runtime image scan used `--ignore-unfixed`, and no other release gate was checked in. A green pipeline could therefore accompany known HIGH/CRITICAL findings, unfixed image vulnerabilities, or a scanner that failed to run.

## Decision

- **`scripts/release-gate.ts`** decides from machine-readable reports: `npm audit --omit=dev --json` (production dependencies) and `trivy image --format json` of the production runtime image, **including unfixed** findings.
- It **fails** on any HIGH or CRITICAL finding not covered by an exception, on expired exceptions, and on malformed exceptions. It reports **ERROR** (exit 2) when a report is missing or isn't a scan result: a scanner error is never a clean result.
- **Exceptions** live in `security/exceptions.json`: `id` (GHSA/CVE), optional `package`, `reason`, `owner`, `expires` (at most 90 days ahead). They're reviewed in the pull request that adds them and lapse on their own.
- CI's `security` job runs `sh scripts/security-scan.sh gate` (blocking). Lint stays report-only (`STRICT=0 … lint`), as before.
- Moderate and low findings stay advisory (reported, not blocking).

## Consequences

- A newly published advisory can turn `main` red without a code change. The fix is an upgrade or a documented, expiring exception, both visible in review.
- Unfixed base-image findings now need an explicit decision instead of being hidden.
- Unit tests (`tests/unit/release-gate.test.ts`) cover clean, advisory, failing, excepted, expired and scanner-unavailable cases.
