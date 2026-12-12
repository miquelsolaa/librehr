// Password sign-in with per-account lockout (SEC-1), split from auth.ts.
import { Hono } from "hono";
import { createHash } from "node:crypto";
import { SignInRequestSchema, createProblemDetails } from "@librehr/contracts";
import { FailureLockout } from "../lib/failure-lockout.js";
import {
  createChallengeToken,
  credentialFingerprint,
  loginEmailFingerprint,
} from "../lib/two-factor-challenge.js";
import type { AuthRoutesContext } from "./auth-context.js";
import { invalidCode } from "./auth-support.js";

export function registerSignInRoute(
  router: Hono,
  ctx: AuthRoutesContext,
): void {
  const { authPort, userRepo, sql, signingSecret, store } = ctx;
  const { signInIpLimit, signInLimit } = ctx.limits;
  const { noActiveMembership, auditBreakGlass, issueSession } = ctx.session;
  const { verifySecondFactor, secondFactorLocked, verifiedFactorSecret } =
    ctx.secondFactor;
  // Per-account lockout of password sign-in (SEC-1). The IP buckets reset per
  // address, so a guesser rotating IPs is stopped only here. The lock applies
  // to every email string, existing or not, so it reveals nothing about which
  // accounts exist. Keys are hashed so no email is stored in clear.
  const PASSWORD_MAX_ATTEMPTS = 10;
  const passwordLockout = new FailureLockout({
    name: "auth.sign-in.password",
    store,
    failureWindowMs: 15 * 60 * 1000,
    lockoutMs: 15 * 60 * 1000,
  });
  const passwordLockKey = (email: string): string =>
    createHash("sha256").update(email.trim().toLowerCase()).digest("hex");

  router.post("/sign-in", signInIpLimit, signInLimit, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = SignInRequestSchema.safeParse(body);

    if (!parsed.success) {
      const problem = createProblemDetails({
        status: 400,
        title: "Validation Error",
        detail: "Invalid sign-in request body",
        code: "VALIDATION_ERROR",
        errors: parsed.error.issues.map((e) => ({
          field: e.path.join("."),
          message: e.message,
        })),
      });
      return c.json(problem, 400, {
        "Content-Type": "application/problem+json",
      });
    }

    const passwordKey = passwordLockKey(parsed.data.email);
    const attempt = await passwordLockout.reserve(
      passwordKey,
      PASSWORD_MAX_ATTEMPTS,
    );
    if (!attempt.allowed) {
      const problem = createProblemDetails({
        status: 429,
        title: "Too Many Requests",
        detail:
          "Too many failed sign-in attempts. Please wait before retrying.",
        code: "SIGN_IN_LOCKED",
      });
      return c.json(problem, 429, {
        "Content-Type": "application/problem+json",
        "Retry-After": Math.ceil(
          passwordLockout.retryAfterMs(attempt.lockedMs) / 1000,
        ).toString(),
      });
    }

    const user = await authPort.verifyCredentials(
      parsed.data.email,
      parsed.data.password,
    );
    // The reservation above already counted this attempt; a success clears
    // the account's failures.
    if (user) await passwordLockout.reset(passwordKey);

    if (!user) {
      const problem = createProblemDetails({
        status: 401,
        title: "Unauthorized",
        detail: "Invalid email or password",
        code: "INVALID_CREDENTIALS",
      });
      return c.json(problem, 401, {
        "Content-Type": "application/problem+json",
      });
    }

    // Check if user has 2FA enabled
    let verifiedTwoFactorSecret: string | undefined;
    const userRow = await userRepo.findById(sql, user.id);
    if (userRow?.twoFactorEnabled) {
      if (parsed.data.twoFactorCode) {
        const result = await verifySecondFactor(
          userRow,
          parsed.data.twoFactorCode,
        );
        if (typeof result === "object") {
          return secondFactorLocked(c, result.lockedMs);
        }
        if (result === "invalid") throw invalidCode();
        verifiedTwoFactorSecret = await verifiedFactorSecret(userRow);
      } else {
        // Return 2FA challenge response
        const secret = signingSecret;
        if (!secret) {
          return c.json(
            createProblemDetails({
              status: 503,
              title: "Service unavailable",
              detail: "Two-factor authentication is unavailable",
              code: "TWO_FACTOR_UNAVAILABLE",
            }),
            503,
            { "Content-Type": "application/problem+json" },
          );
        }
        const challengeToken = createChallengeToken(
          {
            userId: user.id,
            loginEmailProof: loginEmailFingerprint(user.email, secret),
            ...(user.passwordHash
              ? {
                  credentialProof: credentialFingerprint(
                    user.passwordHash,
                    secret,
                  ),
                }
              : {}),
          },
          secret,
        );
        return c.json({
          requiresTwoFactor: true,
          challengeToken,
        });
      }
    }

    // Throws SsoRequiredError (403 SSO_REQUIRED) when every membership
    // requires single sign-on (AUTH-004); the password already verified.
    const session = await authPort.createSession(
      { ...user, twoFactorEnabled: userRow?.twoFactorEnabled ?? false },
      { verifiedTwoFactorSecret },
    );
    if (!session) throw noActiveMembership();
    await auditBreakGlass(session);
    return issueSession(c, session);
  });
}
