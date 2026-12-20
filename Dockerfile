# JoltDesk Web: the hosted version of JoltDesk. See docs/WEB.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY engine-updater.mjs bundle-engine.mjs ./
# The signed Linux build of the same engine version that the desktop app ships.
ARG ENGINE_TAG=bolt-v1.2.1
RUN BOLT_ENGINE_TAG=$ENGINE_TAG node bundle-engine.mjs && rm -rf work

FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium curl fonts-liberation git less openssh-client procps python3 python3-pip python3-venv ripgrep unzip zip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/engine-bundle ./engine-bundle
COPY . .
# The app files belong to root, so the agent, which runs as "node", cannot change them.
RUN mkdir -p /data /projects && chown node:node /data /projects && chmod -R a+rX /app
ENV NODE_ENV=production JOLT_HOSTED=1 JOLT_LISTEN=0.0.0.0 PORT=4317 JOLT_PREVIEW_PORT=4318 \
    BOLT_DATA_DIR=/data JOLT_PROJECTS_DIR=/projects SHELL=/bin/bash CHROME_BIN=/usr/bin/chromium
USER node
EXPOSE 4317 4318
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD curl -fsS -o /dev/null http://127.0.0.1:4317/login || exit 1
CMD ["node","server.mjs"]
