# syntax=docker/dockerfile:1
# One app image for every Node service (api, orchestrator, event-worker, simulator, migrate, test).
# See docs/adr/0005-runtime-and-images.md.
FROM node:24-alpine AS base
WORKDIR /app
RUN apk add --no-cache tini
ENV NODE_OPTIONS="--disable-warning=ExperimentalWarning" NPM_CONFIG_UPDATE_NOTIFIER=false

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force

FROM deps AS app
COPY . .
RUN npm run build:web && rm -rf /root/.npm
LABEL org.opencontainers.image.title="conspectus-app" \
      org.opencontainers.image.licenses="Apache-2.0" \
      io.conspectus.managed="true"
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/api/src/main.ts"]

# Optional browser-test image (compose profile "e2e"). Version must match @playwright/test.
FROM mcr.microsoft.com/playwright:v1.52.0-noble AS e2e
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NODE_OPTIONS="--disable-warning=ExperimentalWarning"
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY . .
CMD ["npx", "playwright", "test", "-c", "tests/e2e/playwright.config.ts"]
