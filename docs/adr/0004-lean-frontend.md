# ADR 0004: Vite + React SPA served by the API (instead of Next.js)

Status: accepted (2026-12-01)

## Context
The spec prefers Next.js with Tailwind and shadcn/ui. The dev host gives Docker 4 GB, and production has 4 GB for the control plane plus 2 event stacks. A Next.js server uses roughly 300–600 MB idle (more in dev mode). Conspectus has no SEO or server-rendering needs beyond a simple landing page.

## Decision
A Vite + React + TypeScript single-page app is built at image-build time and served as static files by the Fastify API. That's zero extra runtime containers and no extra memory. Styling uses plain CSS with design tokens instead of Tailwind/shadcn for M1, to avoid build tooling. Maps use MapLibre GL JS with the OpenFreeMap "liberty" style. Geofences are drawn with a small click-to-place polygon tool rather than Terra Draw.

## Consequences
Saves an estimated 300+ MB of RAM. Revisit Next.js if server rendering becomes a requirement. A Vite dev server with hot reload can be added as an optional profile.
