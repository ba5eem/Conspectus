# Third-party license inventory

Direct dependencies and runtime images. Transitive npm dependencies are pinned in `package-lock.json`. To regenerate a full report:
`docker compose run --rm tools npx --yes license-checker-rseidelsohn --summary`.

## npm (runtime)

| Package | License |
|---|---|
| fastify, @fastify/cookie, @fastify/static | MIT |
| postgres (porsager) | Unlicense |
| ioredis | MIT |
| dockerode | Apache-2.0 |
| nodemailer | MIT-0 |
| zod | MIT |
| aedes (embedded MQTT broker) | MIT |
| mqtt (MQTT.js: simulator and tests) | MIT |
| @fastify/websocket (WebSocket ingestion) | MIT |
| ws (WebSocket server and tests) | MIT |
| Traefik (reverse proxy image, unmodified) | MIT |
| pdfkit (PDF rendering in the event worker) | MIT |
| svg-to-pdfkit (SVG charts into PDF) | MIT |
| yazl (streaming zip for archives and Excel) | MIT |
| hyparquet-writer, hyparquet (Parquet write; read in tests) | MIT |

## npm (build, dev and frontend bundle)

| Package | License |
|---|---|
| react, react-dom | MIT |
| maplibre-gl | BSD-3-Clause |
| qrcode (QR provisioning codes, S22) | MIT |
| vite, @vitejs/plugin-react, vitest | MIT |
| typescript | Apache-2.0 |
| @types/* | MIT |

## Container images

| Image | License |
|---|---|
| node:24-alpine | MIT (Node.js), Alpine packages under their own licenses |
| postgres:17-bookworm + postgresql-17-postgis-3 | PostgreSQL License; PostGIS GPL-2.0 (used unmodified as a separate program) |
| valkey/valkey:8-alpine (Redis-compatible) | BSD-3-Clause |
| axllent/mailpit | MIT |
| zricethezav/gitleaks (CI only) | MIT |
| python:3.12-slim + paho-mqtt (SDK test image, profile `sdk`) | PSF License; paho-mqtt EPL-2.0/EDL-1.0 (dual) |
| curlimages/curl, eclipse-mosquitto (example validation in tests only) | curl License (MIT-like); EPL-2.0/EDL-1.0 |

## Services

| Service | Terms |
|---|---|
| OpenFreeMap tiles | Free and open; data © OpenStreetMap contributors (ODbL), attribution shown on the map |
