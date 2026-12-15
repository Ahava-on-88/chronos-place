# syntax=docker/dockerfile:1
# Build from the repository root:
#   docker build -f services/notifications/Dockerfile -t chronos/notifications .

FROM node:22-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @chronos/notifications... build
# Production dependencies only, with workspace packages copied in (not linked).
RUN pnpm --filter @chronos/notifications deploy --prod --legacy /out

# checkov:skip=CKV_DOCKER_2: no HEALTHCHECK, distroless has no shell or curl; Kubernetes runs the HTTP and gRPC probes
# Distroless: no shell, no package manager, runs as user 65532. Pinned by digest.
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533
WORKDIR /app
COPY --from=build --chown=65532:65532 /out /app
ENV NODE_ENV=production
USER 65532:65532
EXPOSE 8080 50051
# The image entrypoint is node. Core services preload telemetry with --import; restricted services
# run without it (no tracing from the restricted zone).
CMD ["--import", "@chronos/service-kit/instrument", "dist/main.js"]
