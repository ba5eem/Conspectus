# ADR 0040: Native iOS guest app (watch an event, optionally share location)

Status: accepted (2026-12-03, I0)

## Context

The original specification (§23, §29) ruled out native mobile apps in favour of the PWA. On 2026-12-03 the owner asked for an iPhone app that pairs with Conspectus and narrowed it to two functions for a **guest invited to an event**:

1. **Watch** the event: live map, devices and latest values, alerts. Read-only.
2. **Become a device**, if the guest opts in: the phone sends its location to the event's map. The guest can opt in or out at any time.

Sign-in is the same email code as the website. The owner has an Apple Developer account. Apple's reviewers need a way in that does not depend on receiving email.

## Decision

- **A native SwiftUI app in `apps/ios`**, iPhone only, iOS 18 and later. Core logic (server configuration, API errors, and later the API client, models and location queue) lives in a local Swift package, `ConspectusKit`, tested with `swift test` without a simulator. The app target holds only the UI.
- **No Docker for the app.** The owner lifted the Docker-only rule for iOS development: Xcode and the simulator run on the Mac, and device testing happens with the owner on their iPhone. Server work for the app (API, migrations, tests) stays Docker-only.
- **The Xcode project is committed** with file-system-synchronized folders (no per-file project entries), a shared scheme, and a `Base.xcconfig`. Personal signing (the Team ID) goes in a git-ignored `Local.xcconfig`.
- **CI** builds and tests the package and the app on a GitHub macOS runner, unsigned. Nothing is signed, uploaded or published by CI.
- **Guests are event members with the observer role** (S10). Becoming a device reuses the normal device and ingestion path; the server gains a member opt-in endpoint (I3). App sessions use a bearer token kept in the Keychain instead of a browser cookie (I1).
- **Maps:** MapKit (Apple's maps), since it is native, free for apps and needs no tile configuration. The website keeps MapLibre/OpenFreeMap.
- **Scope is fixed to the two functions.** Anything more (push notifications, editing events, other roles) goes through the scope-check rule.

Owner defaults accepted with the plan: opting out stops sharing and keeps past points until the event is deleted (the opt-in screen says so); the event owner can turn guest sharing off for an event (on by default); Apple's reviewers get a fixed code for one review address, set from production secrets, switchable off, limited to a dedicated review event that runs outside the one-event production limit like the demo; accounts can be deleted in the app (App Store guideline 5.1.1(v)), and on the website.

## Alternatives rejected

- **Keep the PWA only:** iOS limits background location and home-screen web apps; the owner wants an App Store app.
- **React Native or another cross-platform toolkit:** only iOS is wanted, and the app is small; SwiftUI keeps it native with no extra runtime.
- **Generating the project with XcodeGen or Tuist:** an extra tool for the owner to install; synchronized folders keep the committed project small and stable.

## Consequences

- A second toolchain (Xcode) in the repo, outside the Docker rule, documented in `apps/ios/README.md`.
- App Store review, privacy labels and a privacy manifest become part of the release process (I4, I5). Submission happens only with the owner's go-ahead.
- Milestones: I0 foundation, I1 sign-in and account deletion, I2 watch an event, I3 share my location, I4 review readiness, I5 TestFlight then App Store.
