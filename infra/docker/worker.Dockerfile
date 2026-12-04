# Multi-stage Dockerfile for @librehr/worker
FROM node:26-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Node 25+ no longer bundles corepack: install it and activate pnpm. The
# version is pinned here (not read from package.json) so this layer stays
# cached; CI fails if it differs from package.json "packageManager".
RUN npm install --global corepack@0.36.0 && corepack enable && corepack prepare pnpm@12.25.1 --activate

FROM base AS builder
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml turbo.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 worker
USER worker

COPY --from=builder --chown=worker:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=worker:nodejs /app/packages ./packages
COPY --from=builder --chown=worker:nodejs /app/apps/worker ./apps/worker

# The worker has no HTTP port. Every 30 s it checks Postgres and pg-boss and,
# when both answer, touches a heartbeat file (src/lib/heartbeat.ts); the probe
# only checks that file is under 90 s old. The start period covers start-up,
# which writes the first heartbeat after every queue is registered.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "apps/worker/healthcheck.mjs"]

CMD ["node", "--import", "tsx", "apps/worker/src/main.ts"]
