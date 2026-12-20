// Identity routes: auth, sessions, me, org structure, employees, invitations,
// setup (split from app.ts; mount order is load-bearing).
import { createAuthRoutes } from "./routes/auth.js";
import { createSessionRoutes } from "./routes/sessions.js";
import { createMeRoutes } from "./routes/me.js";
import { createLoginEmailRoutes } from "./routes/login-email.js";
import { createOrgRoutes } from "./routes/org.js";
import { createEmployeeRoutes } from "./routes/employees.js";
import { createEmployeeExportRoutes } from "./routes/employee-export.js";
import { createEmployeeBadgeRoutes } from "./routes/employee-badge.js";
import { createEmploymentHistoryRoutes } from "./routes/employment-history.js";
import { createDepartmentRoutes } from "./routes/departments.js";
import { createOrgGroupRoutes } from "./routes/org-groups.js";
import { createMembershipRoutes } from "./routes/memberships.js";
import { createMemberTwoFactorRoutes } from "./routes/member-two-factor-reset.js";
import { createLocationRoutes } from "./routes/locations.js";
import { createInvitationRoutes } from "./routes/invitations.js";
import { createSetupRoutes } from "./routes/setup.js";
import { resolveSetupToken } from "./lib/setup-token.js";
import type { Hono } from "hono";
import type { AppContext } from "./app-context.js";

export function mountIdentityRoutes(app: Hono, ctx: AppContext): void {
  const { deps, config, limited, limits, rateLimitStore } = ctx;
  app.route(
    "/v1/auth",
    createAuthRoutes(deps.authPort, deps.sql, {
      rateLimitStore,
      sessionSecret: deps.sessionSecret,
      nodeEnv: deps.nodeEnv,
      trustProxy: deps.trustProxy,
      twoFactor: deps.twoFactor,
      mailPort: deps.mailPort,
      appUrl: config.appUrl,
      passwordReset: deps.passwordReset,
      emailVerification: deps.emailVerification,
    }),
  );
  // AUTH-002: the user's own sessions (list, revoke by id).
  app.route(
    "/v1/auth",
    createSessionRoutes(deps.sql, {
      rateLimitStore,
      nodeEnv: deps.nodeEnv,
      trustProxy: deps.trustProxy,
    }),
  );
  app.route("/v1", createMeRoutes(deps.sql));
  app.route(
    "/v1/me",
    createLoginEmailRoutes(deps.sql, {
      rateLimitStore,
      nodeEnv: deps.nodeEnv,
      trustProxy: deps.trustProxy,
      mailPort: deps.mailPort,
      appUrl: config.appUrl,
    }),
  );
  app.route("/v1", createOrgRoutes(deps.sql));
  // EMP-001 export before the employee routes: /employees/export must win
  // over /employees/:id.
  app.route(
    "/v1",
    createEmployeeExportRoutes(deps.sql, {
      ...limited,
      rateLimit: limits.reportExport,
    }),
  );
  app.route(
    "/v1",
    createEmployeeRoutes(deps.sql, { trustProxy: deps.trustProxy }),
  );
  app.route("/v1", createEmployeeBadgeRoutes(deps.sql));
  app.route("/v1", createEmploymentHistoryRoutes(deps.sql));
  app.route("/v1", createDepartmentRoutes(deps.sql));
  app.route("/v1", createOrgGroupRoutes(deps.sql));
  app.route("/v1", createMembershipRoutes(deps.sql));
  // AUTH-003: an admin resets a member's lost second factor.
  app.route("/v1", createMemberTwoFactorRoutes(deps.sql));
  app.route("/v1", createLocationRoutes(deps.sql));
  app.route(
    "/v1",
    createInvitationRoutes(deps.sql, deps.authPort, deps.mailPort, {
      nodeEnv: deps.nodeEnv,
      trustProxy: deps.trustProxy,
      appUrl: config.appUrl,
      rateLimitStore,
      rateLimits: limits.invitations,
    }),
  );
  app.route(
    "/v1",
    createSetupRoutes(deps.sql, {
      rateLimitStore,
      setupToken: resolveSetupToken({
        setupToken: deps.setupToken,
        sessionSecret: deps.sessionSecret,
      }),
      trustProxy: deps.trustProxy,
      mailPort: deps.mailPort,
      appUrl: config.appUrl,
      emailVerification: deps.emailVerification,
    }),
  );
}
