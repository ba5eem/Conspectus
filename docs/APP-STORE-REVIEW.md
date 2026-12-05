# App Store review readiness (I4)

What the iPhone app needs for Apple's review, and the owner's steps. Submitting (I5) happens only on the owner's go-ahead. Decisions: [ADR 0040](adr/0040-ios-guest-app.md), [ADR 0041](adr/0041-guest-location-sharing.md), [ADR 0042](adr/0042-free-forever.md).

## Checklist

| Item | Status | Where |
|---|---|---|
| Reviewer can sign in without email | Done | Fixed code for one review address, admin switch (below) |
| Something to review without an invitation | Done | Private "App Review" event (simulated drones over Venice) + public demos |
| Account deletion in the app (guideline 5.1.1(v)) | Done (I1) | Settings → Delete account |
| Privacy manifest | Done | `apps/ios/Conspectus/PrivacyInfo.xcprivacy` |
| Privacy policy and terms links | Done | Settings → About; `https://conspectus.cyclebyte.dev/privacy`, `/terms` |
| Location purpose string and background use explained | Done (I3) | Info.plist; the share sheet explains before asking |
| No payments, ads or tracking | Done | Free, no pricing (ADR 0042) |
| Export compliance | Done | `ITSAppUsesNonExemptEncryption = NO` (HTTPS only) |
| App icon 1024 × 1024 | Done | `Assets.xcassets/AppIcon` |
| VoiceOver labels and Dynamic Type | Done | Xcode accessibility audit at the largest text size: `ReviewE2ETests` |
| Screenshots for the listing | Owner, at I5 | Simulator screenshots from `ReviewE2ETests` attachments can be a start |

## Privacy "nutrition label" answers (App Store Connect → App Privacy)

- **Tracking:** No. The app does not track people across apps or websites. It contains no third-party code (only Apple frameworks), so no partner collects data through it. Resend, which sends sign-in emails, runs on the server on our behalf.
- **Data collected:**
  - **Contact info → Email address.** Linked to the person. Purpose: App functionality (sign-in, event invitations). Not used for tracking.
  - **Contact info → Name.** Linked to the person. Purpose: App functionality. The display name a person chooses when sharing their location (often their real name), shown on that event's map. Not used for tracking.
  - **Location → Precise location.** Linked to the person. Purpose: App functionality. Collected only while the person chooses to share their location with an event; shown on that event's map to the people with access. Not used for tracking.
- **Not collected:** phone, contacts, photos, health, financial info, browsing history, search history, identifiers for advertising, usage data, diagnostics, purchases.

## Turning review access on (owner, before submitting)

1. Pick a review address that nobody uses, for example `app-review@conspectus.cyclebyte.dev`. It does not need a mailbox: no email is sent to it.
2. On the server, add the address and a secret six-digit code to `.env.production` (the code is typed at a hidden prompt):

   ```bash
   ssh -t conspectus@<server> 'cd /opt/conspectus && echo APP_REVIEW_EMAIL=app-review@conspectus.cyclebyte.dev >> .env.production && sh scripts/set-secret.sh APP_REVIEW_CODE'
   ```

   Then apply it with `docker compose -f compose.production.yaml --env-file .env.production up -d`.
3. Admin page → Settings → tick **App Store review access** → Save. Within a minute or two the private "App Review" event is live.
4. After approval, untick it. The code stops working at once and the review event is removed. Leave the secret in place for the next review, or delete both lines.

The code allows 10 attempts per 15 minutes in total, and every review sign-in is in the audit log (`auth.app_review_sign_in`). The review address is an ordinary account: it can only watch the review event (as an observer), the public demos, and anything it is invited to.

## Notes for the reviewer (paste into App Review Information)

> Conspectus lets people who are invited to a research event watch its live map, and, if they choose, share their phone's location to that map.
>
> Sign in: tap **Sign in**, enter **app-review@conspectus.cyclebyte.dev**, tap **Send code**, then enter the code **(the six digits set on the server)**. No email is needed for this address.
>
> After signing in you will see the event **App Review**: simulated drones searching the Venice lagoon. Tap it to watch the map, devices and alerts. Tap **Share my location** to try location sharing: you choose a display name, iOS asks for location permission ("While Using"), and your position appears on the event's map. Sharing continues while the phone is locked (the location indicator shows), and stops when you tap **Stop**, when the event ends, or when the organiser turns sharing off. Your position is visible only to people with access to this private event.
>
> Without signing in, **Try a demo** on the first screen shows public demonstrations.
>
> Account deletion: Settings (gear icon) → Delete account.
>
> Conspectus is free, with no ads, tracking, subscriptions or in-app purchases.

## Store listing (as submitted, 2026-12-05)

- **Promotional text:** Watch live research events on a map: drones, sensors and field teams as they report. Share your location with an event only when you choose. Free to use, no ads.
- **Keywords:** live map,field research,GPS,sensors,IoT,drones,telemetry,location sharing,geofence,science,lab
- **Support URL:** https://conspectus.cyclebyte.dev · **Privacy policy:** https://conspectus.cyclebyte.dev/privacy · **Price:** Free
- **Description:** Conspectus puts live research events in your pocket. When someone invites you to their event, you can follow it on a live map: drones, environmental sensors, robots and field teams, updating as their readings arrive. Sections: watch an event live (map, alerts, who is reporting); share your location only if you choose (your name, stop any time, visible only to the event's people); try it without an account (demos); simple private sign-in (one-time email code, delete in Settings); built for people, not profit (free to use, no ads, no tracking, no subscriptions, no in-app purchases). Organisers run events at conspectus.cyclebyte.dev; the app is for the people they invite.

Apple asked (2026-12-05) for a device screen recording and answers on purpose, access, external services (our server on DigitalOcean, Resend for sign-in email, Apple MapKit and Core Location), regional differences (none; English) and regulated content (none). The recording shows: launch, demo, sign-in (creates the account), event map/devices/alerts, sharing and stopping, Settings, account deletion.

## After approval

App Store: **Conspectus by Cyclebyte**, version 1.0, Apple ID 6843213993 (`https://apps.apple.com/app/id6843213993`).

Put the app's Apple ID (App Store Connect → App Information) in `IOS_APP_ID` in `packages/shared/src/site.ts` and deploy: the home page then shows the "Follow the event from the field" section, the footer an "iPhone app" link, and Safari on iPhone its App Store banner.

## How it was tested

- Server: `tests/integration/app-review.test.ts`: the switch, no email sent, wrong code refused, app and web sign-in, the private live review event with the reviewer as observer, location sharing in it, read-only otherwise, not part of the public demo, switching off.
- App: `ReviewE2ETests` (Conspectus-E2E scheme, local stack): the reviewer's path at the largest accessibility text size with `performAccessibilityAudit` on the welcome, email, code, home, event, devices, share and settings screens.
