# ADR 0024: Installable web app with a shell-only service worker

Status: accepted (2026-12-01)

## Context
The roadmap lists a PWA (installable app). Researchers use Conspectus in the field on tablets and phones. Research data is live and private.

## Decision
- **Manifest** (`/manifest.webmanifest`): name, `start_url /app`, standalone display, theme colours, 192/512 icons plus a 512 maskable icon (rendered from SVG sources in `apps/web/public/icons/`), shortcuts (events, live demo, status). The HTML links the manifest, theme colour and Apple touch icon.
- **Service worker** (`/sw.js`, root scope), deliberately conservative:
  - **never** touches `/api/*` or other origins (map tiles), so no research data, sessions or exports are ever cached on the device
  - caches content-hashed build assets and icons cache-first
  - page navigations always go to the network, falling back to a precached **offline page** that explains devices keep sending data to the server
  - old caches are removed on activation
- **Install button:** shown in the header only when the browser offers installation (`beforeinstallprompt`).
- **Headers:** `sw.js`, the manifest and the HTML are served `no-cache` (updates are picked up immediately). `/assets/*` (content-hashed) are `immutable`. The manifest is served as `application/manifest+json`.

## Consequences
- There's no offline data access: the app needs a connection, by design, because data is live and access-controlled.
- Service workers need a secure context: HTTPS in production (ADR 0011), or `*.localhost` in development.
- **Browser testing:** Playwright's offline emulation doesn't reach service-worker fetches. The tests check registration, page control, the precached offline page and that the API is never cached, and open the offline page directly.
