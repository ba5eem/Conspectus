# ADR 0039: Public website pages in the SPA, with server-side page metadata

Status: accepted (2026-12-03, S32)

## Context

The owner asked for informational, technical, legal and portfolio pages (about, engineering, technology, benchmarks, security, privacy, terms, docs, use cases, hire, contact) that match the existing design, support both themes, work on every screen size, and are indexable with their own titles and descriptions. The app is a Vite + React SPA served by the API (ADR 0004); there is no server rendering.

## Decision

- **Pages live in the SPA** (`apps/web/src/site/`), built from the existing design tokens and landing-page styles, and loaded as **one lazy chunk** (about 120 KB) so the app shell does not grow for dashboard users.
- **One metadata list** (`packages/shared/src/site.ts`) defines each public page's path, title, description and sitemap membership. The API uses it to inject the title, description, Open Graph tags and a canonical link into `index.html` for those routes (escaped), and to generate `sitemap.xml` and `robots.txt`. The web app uses the same list to update the title and canonical link on client-side navigation.
- **Navigation:** the primary navigation is for researchers (use cases, free forever, docs, demo, about; pricing removed by ADR 0042). Engineering, technology, benchmarks and Hire Baseem are reached from a four-column footer (Product, Developers, Company, Legal) shared by the landing, pricing and website pages.
- **Diagrams and charts** are hand-written SVG and HTML using design tokens, so they follow the theme without a charting dependency. Every chart has an accessible label and a data table or caption beside it.
- **Content rules:** only verified numbers (TESTING.md, ADRs), each labelled with where it was measured; illustrative use cases are marked as hypothetical; privacy and terms describe implemented behaviour and mark the items that need owner or legal review.

## Alternatives rejected

- **Static HTML pages or a separate site generator:** duplicates the design system and header/footer, and adds a build path.
- **Server rendering (Next.js or a prerender step):** the memory budget argument of ADR 0004 still holds; crawlers get correct titles and descriptions from the injected metadata, and modern crawlers run the SPA for the body.

## Consequences

- Adding a public page means adding it to `SITE_PAGES` and to the site router; `tests/integration/site.test.ts` checks metadata, sitemap and robots for every page, and `tests/e2e/site.spec.ts` checks rendering, overflow at phone width, client-side navigation and axe in both themes.
- Page bodies are rendered by JavaScript; crawlers that don't run it see the right title and description but not the text.
