# syntax=docker/dockerfile:1
# One app image for every Node service (api, orchestrator, event-worker, simulator, migrate, test).
# See docs/adr/0005-runtime-and-images.md.
FROM node:24-alpine AS base
WORKDIR /app
# apk upgrade: pick up Alpine security fixes newer than the base image (Trivy, ADR 0036).
RUN apk upgrade --no-cache && apk add --no-cache tini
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

# Production runtime (S28/S29): production dependencies only (no test runner, bundler or browser tooling),
# sources needed at runtime and the built web app. Same entrypoint and user as "app".
#   docker build --target runtime -t conspectus/app:<version> .
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM base AS runtime
# npm, npx and corepack aren't used at runtime; removing them drops their bundled dependencies from the image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY packages ./packages
COPY services ./services
COPY apps/api ./apps/api
COPY --from=app /app/apps/web/dist ./apps/web/dist
LABEL org.opencontainers.image.title="conspectus-app" \
      org.opencontainers.image.licenses="Apache-2.0" \
      io.conspectus.managed="true"
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "apps/api/src/main.ts"]

# Optional browser-test image (compose profile "e2e"). Version must match @playwright/test.
FROM mcr.microsoft.com/playwright:v1.65.2-noble AS e2e
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NODE_OPTIONS="--disable-warning=ExperimentalWarning"
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY . .
CMD ["npx", "playwright", "test", "-c", "tests/e2e/playwright.config.ts"]
