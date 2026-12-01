# Handoff: "researcher features" (S15–S17)

Date: 2026-12-01 · Owner-selected group · Three PRs, each merged on green CI.

| Part | What | Details | ADR |
|---|---|---|---|
| S15 | Device groups: overlapping coloured groups, CSV `group` column, map and playback filters, rules targeting a group or device, group analytics, report table, archive | [S15](HANDOFF-S15-GROUPS.md) | [0022](adr/0022-device-groups.md) |
| S16 | Event templates: four starters plus saved setups (schema, groups, geofences, rules, map view), applied after provisioning | [S16](HANDOFF-S16-TEMPLATES.md) | [0023](adr/0023-event-templates.md) |
| S17 | Installable app: manifest, icons, shell-only service worker with offline page, Install button | below | [0024](adr/0024-installable-app.md) |

## S17 in practice

- In Chrome or Edge (desktop or Android), an **Install app** button appears in the header. On iOS, use Safari → Share → Add to Home Screen.
- The installed app opens on your events list, with shortcuts to the live demo and status page.
- Without a connection it shows a clear offline page. No research data is stored on the device.

Tests: `tests/integration/pwa.test.ts` (manifest and icons by actual PNG size, service worker headers and scope, no API caching in its source, shell links) and Playwright (secure-context registration, page control, precached offline page, no cached API responses, offline page renders).

## Limitations

- **Offline fallback not browser-tested:** Playwright can't simulate offline for service-worker fetches, so the navigation fallback is checked by its cached page and code, not by a real offline browser run.
- **No offline data access**, by design.
- **iOS** shows no install prompt; installing goes through Safari's share menu.
