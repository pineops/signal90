# syntax=docker/dockerfile:1
# One image for every role. ROLE=migrate runs the release step once per deploy; ROLE=web serves the app on PORT;
# ROLE=worker runs email, alerts and the scheduled jobs. See docs/self-hosting.md.

# The one place the Node image is named, in a FROM line so Dependabot can read it (it cannot read an ARG default).
FROM node:24-bookworm-slim AS base

# Dependencies, from the lockfile only (cached until package.json or package-lock.json changes).
FROM base AS deps
WORKDIR /app
# The type check in the build needs about 2 GB.
ENV NODE_OPTIONS=--max-old-space-size=2560
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# The production build. The Inter font is a committed file, so nothing is downloaded here.
FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM base AS runtime
WORKDIR /app
# The release build passes the GitHub repository address it was built from; the app shows it as the source code link.
ARG SOURCE_REPO_URL=""
# NODE_OPTIONS caps each process's heap; raise it (and the container's memory limit) for a large agency.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOST=0.0.0.0 \
    ROLE=web \
    SOURCE_REPO_URL=${SOURCE_REPO_URL} \
    NODE_OPTIONS=--max-old-space-size=768
# The code belongs to root, so the app's user cannot change it; it writes only the folders made below.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY package.json next.config.mjs tsconfig.json tsconfig.node.json ./
COPY public ./public
COPY src ./src
# The user manuals and their screenshots, read by the in-app Help pages.
COPY docs/manuals ./docs/manuals
COPY --chmod=0755 scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# File storage on disk. Docker Compose mounts the files volume at /data; a new named volume copies this folder's
# owner, so the app user (node, uid 1000) can write it. A host folder (bind mount) must be given to uid 1000 itself.
# /app/var is the default folder when STORAGE_LOCAL_DIR is unset; /app/.next/cache is Next's own cache.
RUN mkdir -p /data /app/var /app/.next/cache && chown node:node /data /app/var /app/.next/cache
USER node
EXPOSE 3000
ENTRYPOINT ["docker-entrypoint.sh"]
