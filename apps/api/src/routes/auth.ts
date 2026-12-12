import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  AuditRepository,
  IdentityRepository,
  TokenRepository,
  UserRepository,
  withTenant,
} from "@librehr/db";
import type { AuthPort } from "../ports/auth.js";
import {
  clearSessionCookie,
  readSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";
import { resolveTwoFactorConfig } from "../lib/two-factor-config.js";
import { challengeSecret } from "../lib/two-factor-challenge.js";

import type { AuthRouteOptions, AuthRoutesContext } from "./auth-context.js";
import { createAuthRateLimiters } from "./auth-rate-limits.js";
import { createAuthSessionHelpers } from "./auth-session.js";
import { createSecondFactorHelpers } from "./auth-second-factor.js";
import { registerEmailVerificationRoutes } from "./auth-email-verification.js";
import { registerPasswordResetRoutes } from "./auth-password-reset.js";
import { registerSignInRoute } from "./auth-sign-in.js";
import { registerTwoFactorManageRoutes } from "./auth-two-factor-manage.js";
import { registerTwoFactorVerifyRoute } from "./auth-two-factor-verify.js";

export type { AuthRouteOptions };

export function createAuthRoutes(
  authPort: AuthPort,
  sql: Sql,
  options: AuthRouteOptions,
) {
  const router = new Hono();
  const signingSecret = challengeSecret(options.sessionSecret);
  const userRepo = new UserRepository();
  const auditRepo = new AuditRepository();
  const tokenRepo = new TokenRepository();
  const identityRepo = new IdentityRepository();
  const cookieOptions: SessionCookieOptions = {
    nodeEnv: options.nodeEnv,
    trustProxy: options.trustProxy,
  };
  const trustProxy = options.trustProxy ?? 0;
  const twoFactor = resolveTwoFactorConfig(options.twoFactor);
  const store = options.rateLimitStore;

  const limits = createAuthRateLimiters(store, trustProxy, signingSecret);
  const session = createAuthSessionHelpers(
    sql,
    authPort,
    auditRepo,
    cookieOptions,
  );
  const secondFactor = createSecondFactorHelpers(
    sql,
    userRepo,
    store,
    twoFactor,
  );
  const ctx: AuthRoutesContext = {
    sql,
    authPort,
    options,
    userRepo,
    auditRepo,
    tokenRepo,
    identityRepo,
    cookieOptions,
    trustProxy,
    twoFactor,
    store,
    signingSecret,
    limits,
    session,
    secondFactor,
  };

  registerSignInRoute(router, ctx);
  registerPasswordResetRoutes(router, ctx);
  registerEmailVerificationRoutes(router, ctx);
  registerTwoFactorVerifyRoute(router, ctx);
  registerTwoFactorManageRoutes(router, ctx);

  // Revokes the current session (cookie, or a Bearer session token from a
  // non-browser client) and clears the cookie. Personal access tokens are
  // revoked through /v1/tokens, not here.
  router.post("/sign-out", async (c) => {
    const authHeader = c.req.header("authorization");
    const bearer = authHeader?.startsWith("Bearer ")
      ? authHeader.substring(7)
      : undefined;
    const tokens = [readSessionCookie(c), bearer].filter(
      (t): t is string => typeof t === "string" && !t.startsWith("lhr_"),
    );
    for (const token of new Set(tokens)) {
      // PRIV-10 (D-15): a sign-out is audited in the session's organization
      // before the session ends. A failed write keeps the session, so the
      // request can be retried and nothing goes unrecorded.
      const session = await authPort.getSession(token);
      if (session) {
        await withTenant(
          sql,
          {
            organizationId: session.user.organizationId,
            userId: session.user.id,
          },
          (tx) =>
            auditRepo.log(tx, {
              actorId: session.user.id,
              action: "auth.sign_out",
              resourceType: "user",
              resourceId: session.user.id,
              metadata: {},
            }),
        );
      }
      await authPort.revokeSession(token);
    }

    clearSessionCookie(c, cookieOptions);
    return c.json({ success: true });
  });

  return router;
}
