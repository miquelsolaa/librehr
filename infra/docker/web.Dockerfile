# Multi-stage Dockerfile for Next.js web frontend
FROM node:26-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Node 25+ no longer bundles corepack: install it and activate pnpm. The
# version is pinned here (not read from package.json) so this layer stays
# cached; CI fails if it differs from package.json "packageManager".
RUN npm install --global corepack@0.36.0 && corepack enable && corepack prepare pnpm@12.23.0 --activate

FROM base AS builder
WORKDIR /app
COPY pnpm-lock.yaml package.json pnpm-workspace.yaml turbo.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN pnpm install --frozen-lockfile
# NEXT_PUBLIC_* values are inlined into the browser bundle at build time;
# setting them when the container starts has no effect. Empty (the default)
# makes the browser call the API on its own origin (/v1/...), which is what
# the bundled Caddyfile routes to the API. Set it only when the API is served
# from a different origin, and rebuild the image whenever it changes.
ARG NEXT_PUBLIC_API_URL=""
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN pnpm --filter web build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs
USER nextjs

COPY --from=builder /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next ./apps/web/.next
COPY --from=builder --chown=nextjs:nodejs /app/node_modules ./node_modules
# pnpm links each app's dependencies (including the `next` binary) under the
# app's own node_modules; without it `next start` is not found.
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=builder --chown=nextjs:nodejs /app/packages ./packages
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/package.json ./apps/web/package.json
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/next.config.ts ./apps/web/next.config.ts

EXPOSE 3000
ENV PORT=3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/healthz || exit 1

# Start Next.js directly rather than through pnpm: the non-root user has no
# corepack cache, so `pnpm` would download itself from the npm registry at
# every container start.
CMD ["node", "apps/web/node_modules/next/dist/bin/next", "start", "apps/web", "--port", "3000"]
