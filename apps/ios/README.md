# Conspectus for iPhone

A guest app for people invited to a Conspectus event (ADR 0040). It does two things:

1. **Watch** the event: live map, devices and latest values, alerts. Read-only.
2. **Share your location**, if you opt in: your phone appears on the event's map as a device. Opt out at any time.

## Layout

- `Conspectus/`: the SwiftUI app (screens, theme, logo, assets). Files are picked up automatically (synchronized folder).
- `ConspectusKit/`: core logic as a Swift package (server configuration, API errors; later the API client, models and location queue). No UI.
- `ConspectusTests/`: app tests (Swift Testing), run on the simulator.
- `Config/Base.xcconfig`: shared settings (bundle ID `dev.cyclebyte.conspectus`, iOS 18+, Swift 6).
- `scripts/make-icon.swift`: renders the App Store icon from the website logo's geometry.

This app is built with Xcode on the Mac, not Docker (SPEC §0.15). Server changes it needs stay Docker-only.

## Commands

```bash
cd apps/ios
swift test --package-path ConspectusKit                       # core logic tests (no simulator)
xcodebuild test -project Conspectus.xcodeproj -scheme Conspectus \
  -destination 'platform=iOS Simulator,name=iPhone 17e' -derivedDataPath build CODE_SIGNING_ALLOWED=NO
open Conspectus.xcodeproj                                      # run from Xcode
swift scripts/make-icon.swift Conspectus/Assets.xcassets/AppIcon.appiconset/AppIcon.png
```

## Running on your iPhone

1. `cp Config/Local.xcconfig.example Config/Local.xcconfig` and set `DEVELOPMENT_TEAM` to your Team ID (Xcode → Settings → Accounts, or developer.apple.com → Membership). `Local.xcconfig` is git-ignored.
2. Open `Conspectus.xcodeproj`, pick your iPhone as the destination and press Run.

## Servers

Release builds talk to `https://conspectus.cyclebyte.dev`. Debug builds can also use the local stack (`docker compose up` → `http://conspectus.localhost:8080`) from the simulator.
