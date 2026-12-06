FROM oven/bun:1.4.4-alpine

# Arguments
ARG APP_HOME=/home/node/app

# Install system dependencies
# "Don't rely on the base image for tools; if you call it, you install it." ;)
RUN apk add --no-cache gcompat tini git git-lfs su-exec shadow dos2unix

# The app's user and home as the Node image named them, which existing mounts and PUID/PGID handling use.
RUN deluser --remove-home bun && addgroup -g 1000 node && adduser -u 1000 -G node -D node

# Create app directory and set ownership
WORKDIR ${APP_HOME}
RUN chown node:node ${APP_HOME}

# Set NODE_ENV to production
ENV NODE_ENV=production

# Bundle app source and set ownership
COPY --chown=node:node . ./

RUN \
  echo "*** Install packages ***" && \
  bun install --frozen-lockfile --production && rm -rf ~/.bun/install/cache

# The engine build for this source, so the container never fetches it at start
RUN \
  echo "*** Fetch the engine ***" && \
  bun engine/fetch.js

# Create config directory and link config.yaml. Added hardcoded dirs(constants.js?)
# that must be present for Non-Root Mode and volumeless docker runs.
RUN \
  rm -f "config.yaml" || true && \
  mkdir -p config data backups && \
  chown -R node:node config data backups && \
  ln -s "./config/config.yaml" "config.yaml"

# The new page's and the libraries' build for this source, so the container never fetches it at start: its
# release's, or built here when the image is built before the release is (the dev dependencies only for this step).
RUN \
  echo "*** The new page ***" && \
  bun install --frozen-lockfile && \
  bun scripts/build-ui.mjs --ensure && \
  rm -rf node_modules && bun install --frozen-lockfile --production && rm -rf ~/.bun/install/cache

# Set the entrypoint script and cleanup
RUN \
  echo "*** Cleanup ***" && \
  mv "./docker/docker-entrypoint.sh" "./" && \
  echo "*** Make docker-entrypoint.sh executable ***" && \
  chmod +x "./docker-entrypoint.sh" && \
  echo "*** Convert line endings to Unix format ***" && \
  dos2unix "./docker-entrypoint.sh" && \
  rm -rf "./docker"

EXPOSE 8000

# Ensure proper handling of kernel signals
ENTRYPOINT ["tini", "--", "./docker-entrypoint.sh"]
