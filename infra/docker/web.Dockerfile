# Multi-stage Dockerfile for Next.js web frontend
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

# The runner needs neither pnpm nor corepack: it starts from plain node and
# runs the self-contained server that `output: "standalone"` produces.
FROM node:26-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

# .next/standalone mirrors the repository layout from outputFileTracingRoot
# (apps/web/server.js plus only the traced node_modules). Static assets and
# public/ are not traced and must sit next to the server.
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public

USER nextjs

EXPOSE 3000
ENV PORT=3000
# The standalone server binds to HOSTNAME; the default would be the
# container's own host name, which the health check and Caddy cannot rely on.
ENV HOSTNAME=0.0.0.0

# 127.0.0.1, not localhost: busybox wget tries ::1 first, and the server
# listens on IPv4 only.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/api/healthz || exit 1

CMD ["node", "apps/web/server.js"]
