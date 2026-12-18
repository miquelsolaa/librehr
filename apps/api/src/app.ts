import { Hono } from "hono";
import {
  resolveAppConfig,
  type AppConfig,
  type AppDependencies,
} from "./app-config.js";
import { mountGlobalMiddleware } from "./app-middleware.js";
import { mountIdentityRoutes } from "./app-routes-identity.js";
import { mountWorkRoutes } from "./app-routes-work.js";
import { mountRecordRoutes } from "./app-routes-records.js";
import { mountEditionAndExtensions } from "./app-routes-extensions.js";
import type { AppContext } from "./app-context.js";
import { createHealthRoutes } from "./routes/health.js";
import { errorHandler } from "./middleware/error-handler.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "./lib/time-chain.js";
import { resolveTimeTrackingConfig } from "./lib/time-tracking-config.js";
import { createPostgresRateLimitStore } from "./lib/rate-limit-store.js";
import { loadOpenApiSpec } from "./lib/openapi-spec.js";

export { resolveAppConfig };
export type { AppConfig, AppDependencies };

export function createApp(deps: AppDependencies) {
  const app = new Hono();
  const timeChainKey = resolveTimeChainKey(deps.timeChainKey);
  const signTimeEvent = createTimeChainSigner(timeChainKey);
  const timeTracking = resolveTimeTrackingConfig(deps.timeTracking);
  const config = resolveAppConfig(deps.config, deps.nodeEnv);
  const rateLimitStore =
    deps.rateLimitStore ??
    createPostgresRateLimitStore(deps.sql, {
      secret: deps.sessionSecret,
      // Fail at startup rather than hash keys with the public dev key.
      requireSecret: config.nodeEnv === "production",
    });
  // Shared by every route-level limiter; overrides are test-only.
  const limited = { rateLimitStore, trustProxy: deps.trustProxy };
  const limits = deps.rateLimits ?? {};
  const ctx: AppContext = {
    deps,
    config,
    rateLimitStore,
    limited,
    limits,
    signTimeEvent,
    timeChainKey,
    timeTracking,
  };

  // 1. Global Middleware Pipeline (per ARCHITECTURE.md 3.2)
  mountGlobalMiddleware(app, ctx);

  // 2. Health & Readiness
  const healthRoutes = createHealthRoutes(deps.sql);
  app.route("/", healthRoutes);

  // 3. OpenAPI 3.1 Spec Endpoint
  app.get("/v1/openapi.json", (c) => c.json(loadOpenApiSpec()));

  mountIdentityRoutes(app, ctx);
  mountWorkRoutes(app, ctx);

  // M4 & M5 Modules
  mountRecordRoutes(app, ctx);

  // 4b. Edition and Business extensions (ADR 0004, LIC-001..003)
  mountEditionAndExtensions(app, ctx);

  // 5. RFC 9457 Problem Details Error Handler
  app.onError(errorHandler);

  return app;
}
