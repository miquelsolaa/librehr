// The global middleware pipeline, in the order ARCHITECTURE.md 3.2 fixes
// (split from app.ts; order is load-bearing).
import { cors } from "hono/cors";
import { TIME_EXPORT_EXPOSED_HEADERS } from "./routes/time-export.js";
import { requestIdMiddleware } from "./middleware/request-id.js";
import { loggerMiddleware } from "./middleware/logger.js";
import { securityHeadersMiddleware } from "./middleware/security-headers.js";
import { createBodyLimitMiddleware } from "./middleware/body-limit.js";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createGlobalRateLimiter } from "./middleware/global-rate-limit.js";
import { createCsrfMiddleware } from "./middleware/csrf.js";
import { tenantContextMiddleware } from "./middleware/tenant-context.js";
import { patScopeMiddleware } from "./middleware/pat-scopes.js";
import { deviceRoleMiddleware } from "./middleware/device-role.js";
import { createTwoFactorEnforcementMiddleware } from "./middleware/two-factor-enforcement.js";
import { SETUP_TOKEN_HEADER } from "@librehr/contracts";
import { createCorsOriginMatcher } from "./lib/cors-origin.js";
import type { Hono } from "hono";
import type { AppContext } from "./app-context.js";

export function mountGlobalMiddleware(app: Hono, ctx: AppContext): void {
  const { deps, config } = ctx;
  app.use(
    "*",
    cors({
      origin: createCorsOriginMatcher({
        nodeEnv: config.nodeEnv,
        allowedOrigins: [
          ...(config.appUrl ? [config.appUrl] : []),
          ...config.corsOrigins,
        ],
      }),
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "X-Request-ID",
        "Idempotency-Key",
        SETUP_TOKEN_HEADER,
      ],
      exposeHeaders: [
        "Content-Length",
        "X-Request-ID",
        ...TIME_EXPORT_EXPOSED_HEADERS,
      ],
      maxAge: 600,
      credentials: true,
    }),
  );
  app.use("*", requestIdMiddleware);
  app.use("*", loggerMiddleware);
  app.use(
    "*",
    securityHeadersMiddleware({ production: config.nodeEnv === "production" }),
  );
  // Before auth: an oversized body is refused before the session lookup.
  app.use("*", createBodyLimitMiddleware());
  const ceiling =
    deps.globalRateLimit &&
    createGlobalRateLimiter({
      ...deps.globalRateLimit,
      trustProxy: deps.trustProxy,
    });
  // In memory, never touches Postgres. Before auth it sheds junk-credential
  // floods; after auth a signed-in request counts against its user rather
  // than its (possibly shared) address.
  if (ceiling) app.use("*", ceiling.beforeAuth);
  app.use("*", createAuthMiddleware(deps.authPort, deps.sql));
  if (ceiling) app.use("*", ceiling.afterAuth);
  app.use(
    "*",
    // The resolved config: an unset NODE_ENV is production (closed), and the
    // CORS_ORIGINS cookie clients are trusted by CORS and CSRF alike.
    createCsrfMiddleware({
      appUrl: config.appUrl,
      allowedOrigins: config.corsOrigins,
      nodeEnv: config.nodeEnv,
    }),
  );
  app.use("*", tenantContextMiddleware);
  app.use("*", patScopeMiddleware);
  // TIM-010: a kiosk device session reaches the kiosk routes and nothing else.
  app.use("*", deviceRoleMiddleware);
  // AUTH-003: an organization that requires 2FA admits members without it
  // to enrolment and sign-out only. After the device check: kiosks are exempt.
  app.use("*", createTwoFactorEnforcementMiddleware(deps.sql));
}
