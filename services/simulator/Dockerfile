# Standalone simulator image (this folder only; no other part of the Conspectus repository is needed).
#   docker build -t conspectus-simulator .
#   docker run --rm conspectus-simulator --help
FROM node:24-alpine
WORKDIR /sim
ENV NODE_OPTIONS="--disable-warning=ExperimentalWarning" NPM_CONFIG_UPDATE_NOTIFIER=false
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src
USER node
ENTRYPOINT ["node", "src/cli.ts"]
CMD ["--help"]
