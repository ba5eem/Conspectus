# ADR 0041: Guest location sharing from the iPhone app

Status: accepted (2026-12-04, I3)

## Context

ADR 0040 lets a person invited to an event opt in to appear on its map as a device, from the iPhone app, and opt out at any time. The event's organiser decides whether that is allowed (on by default). Positions must behave like any device's readings: map, playback, geofence alerts, exports and the tier's reporting interval.

## Decision

- **The server holds the device.** Opting in (`PUT /api/events/:id/location-sharing` with a display name) creates an ordinary device (`phone-xxxxxxxx`) in the event database and a `location_shares` row in the control plane. No device token is issued to the phone. The phone posts positions with its session (`POST /api/events/:id/locations`, up to 100 per request), so stopping, the owner's switch, removal from the team, sign-out and account deletion all take effect on the next upload, which answers 409 (`not_sharing`, `sharing_off`, `event_not_live`) or 404, and the app stops.
- **Positions become telemetry under the event's own field names** (its schema's latitude/longitude mapping), through the shared ingestion core with protocol `phone`. A position-only option skips the event's other *required* sensor fields; types, ranges and the unknown-field rule still apply. Sharing is offered only while the event is collecting (preflight or active) and its schema maps a position.
- **Interval:** the event's expected reporting interval, or 30 s, never below the tier minimum (10 s on the free beta). The phone keeps one fix per interval and re-sends its last position when it hasn't moved, so a guest standing still keeps reporting.
- **Stopping revokes the device** (it no longer counts against the device limit). Readings already shared stay with the event until it is destroyed, like any device's (owner decision, 2026-12-03).
- **The owner's switch** (`PATCH /api/events/:id/location-shares`) is on the website's Team tab with the list of current shares. Turning it off stops every share.
- **The app** uses `CLLocationUpdate.liveUpdates` with a `CLBackgroundActivitySession` and "While Using" permission plus the `location` background mode: iOS shows its location indicator while sharing, and no "Always" permission is needed. Fixes queue on disk (oldest dropped past 2,000) and upload in batches, so positions taken without signal arrive later. Sharing stops on its own at the event's end. One event at a time.

## Consequences

- The privacy notice lists phone location (only when shared; retention follows the event).
- Every start, stop and switch change is in the event's audit log.
- App Review will ask about background location; the opt-in sheet and the system indicator are the answer (I4).
