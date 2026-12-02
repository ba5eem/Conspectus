# ADR 0032: Design system and visual identity

**Status:** accepted (S26, 2026-12-02). A refinement pass over the existing React screens; no frontend rewrite.

## Context

SPEC §22 asks for a distinctive, credible identity drawn from scientific instrumentation, mission control and cartography, with consistent tokens, light and dark themes, a map-first COP, accessible controls and responsive layouts, while avoiding generic dashboard aesthetics (card grids, gradients, oversized type, one accent everywhere). The owner bounded S26 by deliverables: one full pass and up to two corrective visual QA passes.

## Decisions

- **Tokens in CSS custom properties** (`apps/web/src/styles.css`): type scale (14 px base), 4 px spacing scale, 6/4 px radii, colours. Graphite neutrals; **teal only for live/operational state**, **brass for cartographic accents** (eyebrows, active tab rule), **instrument blue for data**, amber and red for warning and critical. Text-safe severity inks (separate from the chart colours) keep small badges at WCAG AA.
- **Type: IBM Plex Sans and IBM Plex Mono** (OFL), self-hosted through `@fontsource`, so no third-party font CDN sees visitors. Mono is used for instrument readouts: micro-labels, counters, timestamps, the lifecycle strip.
- **Themes**: system by default, with a persistent toggle (`data-theme`), applied before first paint. The map basemap follows the theme until the researcher picks one.
- **Shell**: a dark "instrument bar" header in both themes; a compact event header with a four-part lifecycle strip and a live countdown; an accessible WAI-ARIA tablist (arrow keys, Home/End); a skip link; and a map tab that fills the viewport.
- **Landing page** rebuilt around the spec's sections, with an SVG product figure instead of card grids. SEO metadata, generated `robots.txt` and `sitemap.xml`, and `noindex` (meta and `X-Robots-Tag`) on dashboards, events, login and public event pages.
- **Validation**: `tests/e2e/visual.spec.ts` (run with `VISUAL=1`) captures landing, dashboard and six event tabs at 1440×900, 834×1112 and 390×844 in both themes, and runs axe (WCAG 2 A/AA) on five pages, failing on serious or critical violations.

## QA passes (owner limit: one full pass + two corrective)

1. Full pass: tokens, fonts, themes, shell, landing, tablist, responsive rules. Axe: 8 violations (brass contrast, link styling, calendar ARIA roles, `role="alert"` on a list, badge contrast, status header).
2. Corrective 1: phone layout (the map panel didn't stack because a later media rule overrode it; header overflow), tablet forms over-stacking, wizard errors shown before input, greyed calendar, dashboard balance, side-panel alert severity and event time zone, severity sorting, allowance layout, dark gauge track, all axe findings but two.
3. Corrective 2: severity badge inks, status header contrast, and the basemap not following the selected style when provider config arrived after the map was created (a functional defect found in screenshots).

## Consequences

Subjective direction stays open for the owner's integrated review. Screens not covered by the harness (admin sections, analytics, playback, reports, schema) inherit the tokens and base components but were reviewed less closely.
