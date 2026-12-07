# ADR 0045: Public alert disclosure policy and public response caching

- Status: accepted
- Date: 2026-12-07
- Issues: #57 (CX-02), #61 (CX-06)

## Context

Public event pages showed the stored alert message, which is written for the organiser. Only threshold alerts on
undisclosed fields were masked. Other kinds could leak organiser-only details: rule names, raw values of condition
rules, and in proximity alerts the key of the other device, which can be a participant device hidden from the
public. A new alert kind would have been shown in full by default. The masking also checked the rule's
current field, not the field the alert measured.

Public responses were sent with `cache-control: public, max-age=2`. The answer depends on the client address
(dashboard allowlist) and on settings the owner can change at any time, so a shared cache could serve a copy to a
network the allowlist excludes, or after the event went private.

## Decision

- `apps/api/src/public-alerts.ts` defines one explicit policy per alert kind. The policy builds the public text
  from structured fields and what the owner disclosed. Stored messages and rule names are never shown. Kinds with
  no policy are not shown. A unit test reads the event DB's `alerts_kind_check` constraint and fails if any
  allowed kind lacks a policy.
- Alerts record the field they measured (`alerts.field`, event migration 0015). Values appear only when that field
  is currently disclosed. Older alerts (NULL field) never show values.
- Proximity alerts are shown only when both devices are public. Dwell alerts don't name the zone. Geofence
  crossings name the geofence, as the disclosure text says.
- Every public API response, refusals included, is `private, no-store`. These responses are small and
  rate-limited, so short-lived caching wasn't worth the risk.

## Consequences

Public alert text is less detailed than the organiser's view. Adding an alert kind now requires a public policy,
which is intended. Platform-wide endpoints that don't depend on event access (`/api/status`, the demo) keep their
public cache headers.
