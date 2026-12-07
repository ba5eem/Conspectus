# Conspectus for iPhone

A guest app for people invited to a Conspectus event (ADR 0040). It does two things:

1. **Watch** the event: live map, devices and latest values, alerts. Read-only.
2. **Share your location**, if you opt in: your phone appears on the event's map as a device. Opt out at any time.

## Layout

- `Conspectus/`: the SwiftUI app (screens, theme, logo, assets). Files are picked up automatically (synchronized folder).
- `ConspectusKit/`: core logic as a Swift package (server configuration, API errors; later the API client, models and location queue). No UI.
- `ConspectusTests/`: app unit tests (Swift Testing), run on the simulator (scheme `Conspectus`, also on CI).
- `ConspectusUITests/`: end-to-end UI tests against the local stack, reading sign-in codes from Mailpit (scheme `Conspectus-E2E`; skipped when the stack isn't running).
- `Config/Base.xcconfig`: shared settings (bundle ID `dev.cyclebyte.conspectus`, iOS 18+, Swift 6).
- `scripts/make-icon.swift`: renders the App Store icon from the website logo's geometry.

This app is built with Xcode on the Mac, not Docker (SPEC §0.15). Server changes it needs stay Docker-only.

## Commands

```bash
cd apps/ios
swift test --package-path ConspectusKit                       # core logic tests (no simulator)
xcodebuild test -project Conspectus.xcodeproj -scheme Conspectus \
  -destination 'platform=iOS Simulator,name=iPhone 17e' -derivedDataPath build CODE_SIGNING_ALLOWED=NO
docker compose up -d   # (repo root) then, for the end-to-end UI tests:
xcodebuild test -project Conspectus.xcodeproj -scheme Conspectus-E2E \
  -destination 'platform=iOS Simulator,name=iPhone 17e' -derivedDataPath build
open Conspectus.xcodeproj                                      # run from Xcode
swift scripts/make-icon.swift Conspectus/Assets.xcassets/AppIcon.appiconset/AppIcon.png
```

## Running on your iPhone

1. `cp Config/Local.xcconfig.example Config/Local.xcconfig` and set `DEVELOPMENT_TEAM` to your Team ID (Xcode → Settings → Accounts, or developer.apple.com → Membership). `Local.xcconfig` is git-ignored.
2. Open `Conspectus.xcodeproj`, pick your iPhone as the destination and press Run.

## Servers

Release builds talk to `https://conspectus.cyclebyte.dev`. Debug builds have a server picker under the sign-in button for the local stack (`http://conspectus.localhost:8080`); plain HTTP to `*.localhost` is allowed in debug builds only (`Config/Debug-Info.plist`). Launch arguments for testing: `-server local`, `-resetSession YES`.

## Sign-in and account (I1)

Same email code as the website. `POST /api/auth/verify` with `"client": "app"` returns a session token (30 days) instead of a cookie; the app keeps it in the Keychain (this device only) and sends it as `Authorization: Bearer`. The Account screen signs out or deletes the account (`POST /api/account/delete`, email retyped), which the website also offers at `/app/account`.

## Watching an event (I2)

The home screen lists the events you can see (`GET /api/events`), grouped into live, upcoming and ended. Opening a live event shows a MapKit map with the event's devices (greyed when not reporting) and active geofences, a status banner (Live, Updating every few seconds, Offline with the age of the data), device details with readings labelled from the event's schema (message envelope and position fields hidden), and alerts. Updates arrive over the same live WebSocket as the website (`/api/events/:id/live`, bearer token) with polling every 5 s as the fallback; nothing runs in the background. If the invitation is removed the event shows "No longer available"; ended or not-yet-started events say so. The app never changes an event.


## Location sharing semantics (#59, #76)

- Every uploaded point is a real fix with its own measurement time. The heartbeat checks whether sharing is
  still on (`LocationService.liveness`) and retries the queue. It never re-sends an old position as new, so a
  still phone or one without signal shows its last position as old.
- When location permission is revoked, or the location stream ends, sharing stops on the server and the share
  bar says why.
- On launch, only a definitive answer signs out (no token, or 401: `AuthService.checkSession`). Offline or
  with the server in trouble, the app keeps the session, the saved share and the queued points. It shows the
  last known account (or a "Can't reach Conspectus" screen) and retries. Queued points are cleared only on
  explicit sign-out, account deletion, or a definitive invalidation.
- Device validation is still to do: queue points offline, terminate, relaunch offline, reconnect, and check
  that each point arrives once. Test a 401 and an explicit sign-out separately.
