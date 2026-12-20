# Multi-stage Dockerfile for @librehr/api
#
# EDITION=community (default) builds the AGPL image: ee/ is not copied in, and
# the API runs as the Community edition. EDITION=business adds ee/ (LibreHR
# Enterprise License); it only unlocks features with a valid licence key.
#   docker build -f infra/docker/api.Dockerfile --build-arg EDITION=business .
ARG EDITION=community
FROM node:26-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# No build or runtime telemetry: Next.js and Turborepo would otherwise report
# anonymous usage to their vendors from the operator's network.
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
# Node 25+ no longer bundles corepack: install it and activate pnpm. The
# version is pinned here (not read from package.json) so this layer stays
# cached; CI fails if it differs from package.json "packageManager".
RUN npm install --global corepack@0.36.0 && corepack enable && corepack prepare pnpm@12.29.0 --activate

FROM base AS source-community
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml turbo.json ./
COPY packages ./packages
COPY apps/api ./apps/api
# Present in both editions so the runner can copy it; empty in Community.
RUN mkdir -p ee

FROM source-community AS source-business
COPY ee ./ee

FROM source-${EDITION} AS builder
RUN pnpm install --frozen-lockfile
# No compile step: the API runs its TypeScript source through tsx, like the
# worker. `tsc` output cannot run on its own because the workspace packages
# export TypeScript source (bundling is a planned follow-up).

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 librehr
# Mount point of the storage volume (STORAGE_LOCAL_DIR). A new named volume
# copies this ownership, so the non-root API user can write documents.
RUN mkdir -p /data/storage && chown librehr:nodejs /data/storage
USER librehr

COPY --from=builder --chown=librehr:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=librehr:nodejs /app/packages ./packages
COPY --from=builder --chown=librehr:nodejs /app/ee ./ee
COPY --from=builder --chown=librehr:nodejs /app/apps/api ./apps/api

EXPOSE 3001
ENV PORT=3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3001/healthz || exit 1

CMD ["node", "--import", "tsx", "apps/api/src/index.ts"]
