# syntax=docker/dockerfile:1.7
#
# Multi-stage production image.
#
#   deps     node:22.24.0-bookworm-slim   -> production dependencies only
#   runtime  distroless/nodejs22 (nonroot) -> no shell, no npm, no package manager
#
# Both stages are pinned by tag *and* digest, so a rebuild cannot silently pull
# a different image. Refresh the digests with:
#   docker buildx imagetools inspect node:22.24.0-bookworm-slim
#   docker buildx imagetools inspect gcr.io/distroless/nodejs22-debian12:nonroot

# --------------------------------------------------------------------------
# Stage 1: dependencies
# --------------------------------------------------------------------------
FROM node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS deps

WORKDIR /app

# Manifests first: this layer invalidates only when dependencies change, not
# on every source edit.
COPY package.json package-lock.json ./

# npm ci is reproducible (respects the lockfile); --omit=dev keeps test and
# build tooling out of the runtime image.
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force

# --------------------------------------------------------------------------
# Stage 2: runtime
# --------------------------------------------------------------------------
FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e AS runtime

# Build metadata, stamped by CI (docker/build-push-action `build-args`).
# Defaults keep a plain `docker build` working with no arguments.
ARG APP_VERSION=1.0.0
ARG APP_REVISION=local
ARG BUILD_DATE=1970-01-01T00:00:00Z

# OCI image metadata
# https://github.com/opencontainers/image-spec/blob/main/annotations.md
LABEL org.opencontainers.image.title="devops-task-service" \
      org.opencontainers.image.description="Node.js service exposing a greeting, health probe and Prometheus metrics." \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${APP_REVISION}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://git.example.com/platform/devops-task-service" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="Platform Engineering" \
      org.opencontainers.image.base.name="gcr.io/distroless/nodejs22-debian12:nonroot" \
      org.opencontainers.image.base.digest="sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e"

ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=512" \
    PORT=3000 \
    HOST=0.0.0.0 \
    LOG_LEVEL=info \
    ENVIRONMENT=production \
    APP_VERSION="${APP_VERSION}" \
    SHUTDOWN_TIMEOUT_MS=10000

WORKDIR /app

# distroless ships numeric USER 65532 (nonroot) with no shell and no home
# directory; --chown keeps every runtime file owned by that user.
COPY --chown=65532:65532 --from=deps /app/node_modules ./node_modules
COPY --chown=65532:65532 package.json ./
COPY --chown=65532:65532 src ./src
COPY --chown=65532:65532 docker/healthcheck.js ./healthcheck.js

# 65532:65532 = nonroot:nonroot. Already the base image's default; repeated so
# the intent survives a base-image change.
USER 65532:65532

EXPOSE 3000

# distroless has no shell and no curl, so the probe is a small Node script.
# NOTE: dockerfilelint (unmaintained since 2019) flags --start-period as an
# invalid argument; it is valid Docker/BuildKit syntax (Docker 17.05+) and is
# what keeps the container from being marked unhealthy during startup.
# hadolint, the maintained linter, accepts it.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/nodejs/bin/node", "/app/healthcheck.js"]

# The distroless nodejs image sets ENTRYPOINT ["/nodejs/bin/node"], so CMD is
# the script path only — no "node" prefix. Node runs as PID 1 and receives
# SIGTERM directly, which is what makes the graceful drain work under
# `docker stop` and under Kubernetes pod termination.
CMD ["/app/src/server.js"]
