// Edition endpoint and Business extension mounting (ADR 0004, LIC-001..003).
import { createEditionRoutes } from "./routes/edition.js";
import { mountBusinessRoutes } from "./extensions/business-routes.js";
import { communityLicense } from "./extensions/community.js";
import { requireAuth } from "./middleware/auth.js";
import { AppError } from "./errors/index.js";
import { createOidcHttpClient } from "./lib/oidc-http.js";
import { createCompleteSignIn } from "./lib/complete-sign-in.js";
import { challengeSecret } from "./lib/two-factor-challenge.js";
import { createRateLimiter } from "./middleware/rate-limit.js";
import { UserRepository } from "@librehr/db";
import type { Hono } from "hono";
import type { AppContext } from "./app-context.js";

export function mountEditionAndExtensions(app: Hono, ctx: AppContext): void {
  const { deps, config, rateLimitStore } = ctx;
  app.route("/v1", createEditionRoutes(deps.license ?? communityLicense()));
  const userRepo = new UserRepository();
  mountBusinessRoutes(app, deps.extensions ?? [], {
    sql: deps.sql,
    requireAuth,
    publicApiUrl: config.publicApiUrl,
    createError: (init) => new AppError(init),
    appUrl: config.appUrl,
    rateLimit: (name, limit) =>
      createRateLimiter({
        name: `ext.${name}`,
        store: rateLimitStore,
        windowMs: limit.windowMs,
        max: limit.max,
        trustProxy: deps.trustProxy,
        account: limit.account,
      }),
    oidcHttp:
      config.oidcHttp ??
      // Same development escape hatch as webhooks (never in production).
      createOidcHttpClient({
        allowPrivate: config.webhooksAllowPrivate,
        resolve: config.resolveHost,
      }),
    completeSignIn: createCompleteSignIn({
      authPort: deps.authPort,
      findUser: (userId) => userRepo.findById(deps.sql, userId),
      challengeSecret: challengeSecret(deps.sessionSecret),
      cookie: { nodeEnv: deps.nodeEnv, trustProxy: deps.trustProxy },
    }),
  });
}
