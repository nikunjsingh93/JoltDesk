# JoltDesk Web: the hosted version of JoltDesk. See docs/WEB.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY engine-updater.mjs bundle-engine.mjs ./
# The signed Linux build of the same engine version that the desktop app ships.
ARG ENGINE_TAG=pi-bolt-v1.6.0
RUN BOLT_ENGINE_TAG=$ENGINE_TAG node bundle-engine.mjs && rm -rf work

FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates chromium curl fonts-liberation git less openssh-client procps python3 python3-pip python3-venv ripgrep unzip zip \
 && rm -rf /var/lib/apt/lists/*
# Optional Android build tools. Set JOLT_ANDROID=accept-license in .env only if you accept
# the Android SDK licence: https://developer.android.com/studio/terms
ARG ANDROID_SDK_LICENSE=
# An idle Gradle would keep about 1 GB of memory for 3 hours, so it stops after 5 minutes.
ENV JAVA_HOME=/opt/jdk GRADLE_OPTS=-Dorg.gradle.daemon.idletimeout=300000
ENV ANDROID_HOME=/opt/android-sdk ANDROID_USER_HOME=/data/cache/android GRADLE_USER_HOME=/data/cache/gradle npm_config_cache=/data/cache/npm
ENV PATH=$PATH:/opt/jdk/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:/opt/gradle/bin
COPY install-android.sh /tmp/
RUN if [ "$ANDROID_SDK_LICENSE" = accept-license ]; then bash /tmp/install-android.sh; fi; rm /tmp/install-android.sh
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/engine-bundle ./engine-bundle
COPY . .
# The app files belong to root, so the agent, which runs as "node", cannot change them.
RUN mkdir -p /data /projects && chown node:node /data /projects && chmod -R a+rX /app
# No NODE_ENV here: the agent's commands inherit it, and "production" makes npm skip build tools such as Vite.
ENV JOLT_HOSTED=1 JOLT_LISTEN=0.0.0.0 PORT=4317 JOLT_PREVIEW_PORT=4318 \
    BOLT_DATA_DIR=/data JOLT_PROJECTS_DIR=/projects SHELL=/bin/bash CHROME_BIN=/usr/bin/chromium
USER node
EXPOSE 4317 4318
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s CMD curl -fsS -o /dev/null http://127.0.0.1:4317/login || exit 1
CMD ["node","server.mjs"]
