import { Hono, type Context } from "hono";
import type { Sql } from "postgres";
import { createHash } from "node:crypto";
import {
  EmailVerificationConfirmSchema,
  EmailVerificationRequestSchema,
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
  SignInRequestSchema,
  TwoFactorEnableRequestSchema,
  TwoFactorVerifyRequestSchema,
  TwoFactorDisableRequestSchema,
  createProblemDetails,
  type AuthUser,
  type TwoFactorEnableResponse,
} from "@librehr/contracts";
import {
  generateTotpSecret,
  generateTotpUri,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchTotpStep,
} from "@librehr/core";
import {
  AuditRepository,
  IdentityRepository,
  TokenRepository,
  UserRepository,
  withTenant,
  type UserRow,
} from "@librehr/db";
import type { AuthPort, AuthSession } from "../ports/auth.js";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { requireAuth } from "../middleware/auth.js";
import {
  clearSessionCookie,
  readSessionCookie,
  setSessionCookie,
  type SessionCookieOptions,
} from "../lib/session-cookie.js";
import {
  ConflictError,
  SsoBreakGlassRequiredError,
  UnauthorizedError,
  ValidationError,
} from "../errors/index.js";
import type { MailPort } from "../ports/mail.js";
import { logger } from "../middleware/logger.js";
import {
  createPasswordResetToken,
  passwordResetEmail,
  resetPasswordWithToken,
} from "../lib/password-reset.js";
import {
  sendEmailVerification,
  verifyEmailWithToken,
  type EmailVerificationOptions,
} from "../lib/email-verification.js";
import { requireInteractiveSession } from "../middleware/pat-scopes.js";
import { parseJsonBody } from "../lib/validate.js";
import { FailureLockout } from "../lib/failure-lockout.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  resolveTwoFactorConfig,
  type TwoFactorConfigInput,
} from "../lib/two-factor-config.js";
import {
  challengeSecret,
  createChallengeToken,
  credentialFingerprint,
  loginEmailFingerprint,
  verifyChallengeToken,
} from "../lib/two-factor-challenge.js";

export interface AuthRouteOptions {
  /** Shared store of the rate limits and the 2FA lockout (issue #35). */
  rateLimitStore: RateLimitStore;
  /** Overrides of the 2FA defaults (pending setup TTL, recovery codes). */
  twoFactor?: TwoFactorConfigInput | undefined;
  /** Signing key for 2FA challenge tokens; comes from the validated env. */
  sessionSecret?: string | undefined;
  nodeEnv?: SessionCookieOptions["nodeEnv"];
  /** Trusted reverse-proxy hops (TRUST_PROXY) for rate-limit client IPs. */
  trustProxy?: number | undefined;
  /** Sends password reset emails (AUTH-001); without it no email goes out. */
  mailPort?: MailPort | undefined;
  /** Public web app URL (APP_URL), the base of password reset links. */
  appUrl?: string | undefined;
  /** Overrides of the reset limits (tests); see lib/password-reset.ts. */
  passwordReset?:
    { maxLinksPerAccountPerHour?: number | undefined } | undefined;
  /** Overrides of the email verification defaults (cap, link lifetime). */
  emailVerification?: EmailVerificationOptions | undefined;
}

/** A JSON body field for rate-limit keys; never throws. */
async function bodyField(c: Context, field: string): Promise<string | null> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && field in body) {
      const value = (body as Record<string, unknown>)[field];
      return typeof value === "string" ? value : null;
    }
  } catch {
    // Malformed bodies are rejected by the route itself.
  }
  return null;
}

function currentUser(c: Context): AuthUser {
  return (c.get as (key: string) => unknown)("user") as AuthUser;
}

const invalidCode = () =>
  new UnauthorizedError({
    code: "INVALID_2FA_CODE",
    detail: "Invalid two-factor authentication code",
  });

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
  const minute = 60 * 1000;
  const store = options.rateLimitStore;

  // Brute-force limits (AUTH-001). Each endpoint has a per-IP bucket and a
  // tighter per IP+account bucket, so one account cannot be hammered from an
  // IP and one IP cannot spray many accounts beyond the IP budget.
  const perIp = (name: string) =>
    createRateLimiter({ name, store, windowMs: minute, max: 30, trustProxy });
  const signInIpLimit = perIp("auth.sign-in.ip");
  const verifyIpLimit = perIp("auth.2fa-verify.ip");
  const signInLimit = createRateLimiter({
    name: "auth.sign-in.account",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: (c) => bodyField(c, "email"),
    // SEC-1: the account budget applies across every IP, so rotating IPs
    // cannot multiply guesses against one email address.
    keyBy: "account",
  });
  const verifyLimit = createRateLimiter({
    name: "auth.2fa-verify.account",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: async (c) => {
      const token = await bodyField(c, "challengeToken");
      return token
        ? (verifyChallengeToken(token, signingSecret)?.userId ?? null)
        : null;
    },
  });
  const sessionUserLimit = createRateLimiter({
    name: "auth.2fa-manage.user",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
    account: (c) => currentUser(c).id,
  });

  const issueSession = (c: Context, session: AuthSession) => {
    setSessionCookie(c, session.token, session.expiresAt, cookieOptions);
    // The token travels only in the httpOnly cookie, never in the body.
    return c.json({
      user: session.user,
      expiresAt: session.expiresAt.toISOString(),
    });
  };

  // AUTH-004: a password session that opened in an organization requiring
  // SSO is a break-glass sign-in (admin with TOTP). It is audited in that
  // organization; if the entry cannot be written, the session is revoked so
  // no break-glass sign-in goes unrecorded.
  const auditBreakGlass = async (session: AuthSession) => {
    if (!session.breakGlass) return;
    try {
      await withTenant(
        sql,
        {
          organizationId: session.user.organizationId,
          userId: session.user.id,
        },
        (tx) =>
          auditRepo.log(tx, {
            actorId: session.user.id,
            action: "auth.sso.break_glass",
            resourceType: "user",
            resourceId: session.user.id,
            metadata: { authMethod: "password" },
          }),
      );
    } catch (err) {
      await authPort.revokeSession(session.token);
      throw err;
    }
  };

  const noActiveMembership = () =>
    new UnauthorizedError({
      code: "INVALID_CREDENTIALS",
      detail: "Invalid email or password",
    });

  // Per-account lockout of second-factor checks (AUTH-003): the IP buckets
  // above do not stop a guesser that rotates IPs against one account.
  const secondFactorLockout = new FailureLockout({
    name: "auth.2fa",
    store,
    failureWindowMs: twoFactor.lockout.failureWindowMs,
    lockoutMs: twoFactor.lockout.lockoutMs,
  });
  const lockoutKey = (userId: string) => `user:${userId}`;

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

  /**
   * Checks a TOTP or single-use recovery code for an account.
   *
   * - Every check first reserves an attempt atomically (issue #35): at most
   *   `maxFailures` codes are checked per window, even when guesses arrive
   *   concurrently at several replicas. `{ lockedMs }`: the account is
   *   locked and nothing is checked. A correct code clears the counter.
   * - A TOTP code is accepted only for a time step later than the last one
   *   accepted (no replay, also not by parallel requests).
   * - A recovery code is burned in the same conditional UPDATE that accepts
   *   it, so it works once even under concurrency.
   * A legacy plaintext TOTP secret is re-encrypted once a code verified
   * against it.
   */
  const verifySecondFactor = async (
    userRow: UserRow,
    rawCode: string,
  ): Promise<"ok" | "invalid" | { lockedMs: number }> => {
    const key = lockoutKey(userRow.id);
    const reservation = await secondFactorLockout.reserve(
      key,
      twoFactor.lockout.maxFailures,
    );
    if (!reservation.allowed) return { lockedMs: reservation.lockedMs };

    const code = rawCode.trim();
    const secret = userRow.twoFactorSecret;
    const step = secret ? matchTotpStep(secret, code) : null;
    const valid =
      step !== null
        ? !!userRow.twoFactorStoredSecret &&
          (await userRepo.consumeTotpStep(
            sql,
            userRow.id,
            step,
            userRow.twoFactorStoredSecret,
          ))
        : await userRepo.burnRecoveryCode(
            sql,
            userRow.id,
            hashRecoveryCode(code),
          );

    // The reservation already counted this failure.
    if (!valid) return "invalid";
    await secondFactorLockout.reset(key);
    if (secret && userRow.twoFactorSecretIsPlaintext) {
      await userRepo.reencryptTwoFactorSecret(sql, userRow.id, secret);
    }
    return "ok";
  };

  // Re-read after verification so legacy plaintext migration is included, and
  // bind session creation to the factor that actually accepted the code.
  const verifiedFactorSecret = async (verified: UserRow): Promise<string> => {
    const current = await userRepo.findById(sql, verified.id);
    if (
      !current?.twoFactorEnabled ||
      !current.twoFactorStoredSecret ||
      !verified.twoFactorSecret ||
      current.twoFactorSecret !== verified.twoFactorSecret
    ) {
      throw invalidCode();
    }
    return current.twoFactorStoredSecret;
  };

  const secondFactorLocked = (c: Context, lockedMs: number) =>
    c.json(
      createProblemDetails({
        status: 429,
        title: "Too Many Requests",
        detail:
          "Too many failed two-factor attempts. Please wait before retrying.",
        code: "TWO_FACTOR_LOCKED",
      }),
      429,
      {
        "Content-Type": "application/problem+json",
        "Retry-After": Math.ceil(lockedMs / 1000).toString(),
      },
    );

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

  // AUTH-001 password reset. The request answers 202 for any well-formed
  // email and sends the email without awaiting it, so neither the status nor
  // the response time tells whether an account exists. Besides these
  // per-IP buckets, createPasswordResetToken caps links per account in the
  // database, so rotating IPs cannot flood one inbox.
  const resetRequestLimit = createRateLimiter({
    name: "auth.password-reset.account",
    store,
    windowMs: 15 * minute,
    max: 5,
    trustProxy,
    account: (c) => bodyField(c, "email"),
  });
  // Tokens are 256-bit, so guessing is hopeless; a per-IP bucket is enough.
  const resetConfirmLimit = createRateLimiter({
    name: "auth.password-reset-confirm.ip",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
  });
  const resetLinksPerHour = options.passwordReset?.maxLinksPerAccountPerHour;
  const { mailPort, appUrl } = options;
  if (!mailPort || !appUrl) {
    logger.warn(
      { mail: Boolean(mailPort), appUrl: Boolean(appUrl) },
      "password reset and email verification emails are off: SMTP or APP_URL is not configured",
    );
  }

  router.post(
    "/password-reset",
    perIp("auth.password-reset.ip"),
    resetRequestLimit,
    async (c) => {
      const body = await c.req.json().catch(() => null);
      const parsed = PasswordResetRequestSchema.safeParse(body);
      if (!parsed.success) throw ValidationError.fromZod(parsed.error);
      const { email, locale = "ca" } = parsed.data;
      if (!mailPort || !appUrl) return c.json({ success: true }, 202);

      void createPasswordResetToken(sql, email, resetLinksPerHour)
        .then((created) => {
          if (!created) return;
          const message = passwordResetEmail(appUrl, locale, created.token);
          return mailPort.sendMail({ to: email, ...message });
        })
        .catch((err: unknown) => {
          // Only the error class and code: SMTP messages often quote the
          // recipient address.
          const code =
            typeof err === "object" && err !== null && "code" in err
              ? String(err.code)
              : undefined;
          logger.error(
            { errName: err instanceof Error ? err.name : "unknown", code },
            "password reset email failed",
          );
        });

      return c.json({ success: true }, 202);
    },
  );

  router.post(
    "/password-reset/confirm",
    perIp("auth.password-reset-confirm.ip-burst"),
    resetConfirmLimit,
    async (c) => {
      const body = await c.req.json().catch(() => null);
      const parsed = PasswordResetConfirmSchema.safeParse(body);
      if (!parsed.success) throw ValidationError.fromZod(parsed.error);

      const userId = await resetPasswordWithToken(
        sql,
        parsed.data.token,
        parsed.data.password,
      );
      if (!userId) {
        throw new ValidationError({
          code: "RESET_TOKEN_INVALID",
          detail: "The reset link is invalid, used or expired",
        });
      }
      return c.json({ success: true });
    },
  );

  // AUTH-001 email verification. Requesting a link needs an interactive
  // session (personal access tokens are refused). Confirming needs the
  // 256-bit token and the account password, but no session, so the link
  // works on another device; it grants no session. The password stops a
  // stranger who got a link sent to a mistyped address from verifying it
  // and then requesting reset links. Besides these buckets,
  // createEmailVerificationToken caps links per account in the database.
  const verificationUserLimit = createRateLimiter({
    name: "auth.email-verification.user",
    store,
    windowMs: 15 * minute,
    max: 3,
    trustProxy,
    account: (c) => currentUser(c).id,
  });
  const verificationConfirmLimit = createRateLimiter({
    name: "auth.email-verification-confirm.ip",
    store,
    windowMs: minute,
    max: 10,
    trustProxy,
  });
  // Password guesses against one link, like the per-account sign-in bucket.
  const verificationConfirmTokenLimit = createRateLimiter({
    name: "auth.email-verification-confirm.token",
    store,
    windowMs: 15 * minute,
    max: 5,
    trustProxy,
    account: (c) => bodyField(c, "token"),
  });

  router.post(
    "/email-verification",
    requireAuth,
    perIp("auth.email-verification.ip"),
    verificationUserLimit,
    async (c) => {
      requireInteractiveSession(c);
      const user = currentUser(c);
      const body: unknown = await c.req.json().catch(() => ({}));
      const parsed = EmailVerificationRequestSchema.safeParse(body ?? {});
      if (!parsed.success) throw ValidationError.fromZod(parsed.error);
      if (!mailPort || !appUrl) {
        return c.json(
          createProblemDetails({
            status: 503,
            title: "Service unavailable",
            detail: "Email is not configured on this instance",
            code: "EMAIL_UNAVAILABLE",
          }),
          503,
          { "Content-Type": "application/problem+json" },
        );
      }
      let locale: string | undefined = parsed.data.locale;
      if (!locale) {
        const [org] = await sql<{ defaultLocale: string }[]>`
          SELECT default_locale AS "defaultLocale" FROM organizations
          WHERE id = ${user.organizationId}`;
        locale = org?.defaultLocale;
      }
      sendEmailVerification(
        sql,
        { mailPort, appUrl },
        user.id,
        locale,
        options.emailVerification,
      );
      return c.json({ success: true }, 202);
    },
  );

  router.post(
    "/email-verification/confirm",
    perIp("auth.email-verification-confirm.ip-burst"),
    verificationConfirmLimit,
    verificationConfirmTokenLimit,
    async (c) => {
      const body = await c.req.json().catch(() => null);
      const parsed = EmailVerificationConfirmSchema.safeParse(body);
      if (!parsed.success) throw ValidationError.fromZod(parsed.error);
      const result = await verifyEmailWithToken(
        sql,
        parsed.data.token,
        parsed.data.password,
      );
      if (result.status === "invalid_token") {
        throw new ValidationError({
          code: "VERIFICATION_TOKEN_INVALID",
          detail: "The verification link is invalid, used or expired",
        });
      }
      if (result.status === "invalid_password") {
        throw new UnauthorizedError({
          code: "INVALID_CREDENTIALS",
          detail: "Invalid password",
        });
      }
      return c.json({ success: true });
    },
  );

  // Verify 2FA challenge token and issue session
  router.post("/2fa/verify", verifyIpLimit, verifyLimit, async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = TwoFactorVerifyRequestSchema.safeParse(body);

    if (!parsed.success) {
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Validation Error",
          detail: "Invalid verification request",
          code: "VALIDATION_ERROR",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    }

    const challenge = verifyChallengeToken(
      parsed.data.challengeToken,
      signingSecret,
    );
    const expiredChallenge = () =>
      new UnauthorizedError({
        code: "EXPIRED_CHALLENGE",
        detail: "Two-factor challenge token has expired or is invalid",
      });
    if (!challenge || !signingSecret) throw expiredChallenge();

    const userRow = await userRepo.findById(sql, challenge.userId);
    if (!userRow || !userRow.twoFactorEnabled) {
      return c.json(
        createProblemDetails({
          status: 401,
          title: "Unauthorized",
          detail: "User not found or 2FA not enabled",
          code: "INVALID_USER",
        }),
        401,
        { "Content-Type": "application/problem+json" },
      );
    }

    const [credential] = await sql<{ passwordHash: string | null }[]>`
      SELECT password_hash AS "passwordHash" FROM users WHERE id = ${userRow.id}
    `;
    if (
      challenge.authMethod !== "sso" &&
      (challenge.loginEmailProof !==
        loginEmailFingerprint(userRow.email, signingSecret) ||
        !credential?.passwordHash ||
        challenge.credentialProof !==
          credentialFingerprint(credential.passwordHash, signingSecret))
    ) {
      throw expiredChallenge();
    }

    const result = await verifySecondFactor(userRow, parsed.data.code);
    if (typeof result === "object") {
      return secondFactorLocked(c, result.lockedMs);
    }
    if (result === "invalid") throw invalidCode();

    const verifiedTwoFactorSecret = await verifiedFactorSecret(userRow);

    // After SSO the challenge names the configuration's organization, so
    // the session stays there; after a password, the same deterministic
    // default membership as password sign-in.
    const session = await authPort.createSession(
      {
        id: userRow.id,
        email: userRow.email,
        name: userRow.name,
        twoFactorEnabled: true,
        ...(credential?.passwordHash
          ? { passwordHash: credential.passwordHash }
          : {}),
        ...(challenge.organizationId
          ? { organizationId: challenge.organizationId }
          : {}),
      },
      {
        authMethod: challenge.authMethod ?? "password",
        verifiedTwoFactorSecret,
      },
    );
    if (!session) {
      return c.json(
        createProblemDetails({
          status: 401,
          title: "Unauthorized",
          detail: "User not found or 2FA not enabled",
          code: "INVALID_USER",
        }),
        401,
        { "Content-Type": "application/problem+json" },
      );
    }
    await auditBreakGlass(session);
    return issueSession(c, session);
  });

  const alreadyEnabled = () =>
    new ConflictError({
      code: "TWO_FACTOR_ALREADY_ENABLED",
      detail: "Two-factor authentication is already enabled",
    });

  // Setup 2FA: the server generates the secret and recovery codes and keeps
  // them as a pending setup (secret envelope-encrypted, codes hashed) for a
  // short time. They are shown once here and confirmed by /2fa/enable.
  router.post("/2fa/setup", requireAuth, sessionUserLimit, async (c) => {
    const user = currentUser(c);
    const secret = generateTotpSecret();
    const { plainCodes, hashedCodes } = generateRecoveryCodes(
      twoFactor.recoveryCodeCount,
    );
    const started = await userRepo.startTwoFactorSetup(
      sql,
      user.id,
      secret,
      hashedCodes,
      twoFactor.pendingSetupTtlMs,
    );
    // Never replace an active secret: the user must disable 2FA first.
    if (!started) throw alreadyEnabled();

    return c.json({
      secret,
      qrUri: generateTotpUri({
        secret,
        accountName: user.email,
        issuer: "LibreHR",
      }),
      recoveryCodes: plainCodes,
    });
  });

  // Enable 2FA: only a code that verifies against the pending server-side
  // secret promotes it. The client never supplies the secret or the codes.
  router.post("/2fa/enable", requireAuth, sessionUserLimit, async (c) => {
    const user = currentUser(c);
    const { code } = await parseJsonBody(c, TwoFactorEnableRequestSchema);

    const pending = await userRepo.findPendingTwoFactor(sql, user.id);
    if (!pending) {
      if ((await userRepo.findById(sql, user.id))?.twoFactorEnabled) {
        throw alreadyEnabled();
      }
      throw new ConflictError({
        code: "TWO_FACTOR_SETUP_EXPIRED",
        detail:
          "No two-factor setup is pending or it has expired; start the setup again",
      });
    }

    const step = matchTotpStep(pending.secret, code);
    if (step === null) {
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Invalid Code",
          detail:
            "The 6-digit TOTP code entered did not match the authenticator key",
          code: "INVALID_TOTP_CODE",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    }

    // Enabling a second factor ends every other session of the account and
    // revokes its personal access tokens in every organization it belongs to
    // (issue #35): a session or token obtained by someone else with the
    // password alone must not survive it. The current session is kept.
    // Promotion, revocation and the audit entries share one transaction: if
    // any step fails, 2FA stays off and every session and token still works,
    // and once it commits none of the revoked credentials do.
    const currentToken = (
      (c.get as (key: string) => unknown)("session") as AuthSession | undefined
    )?.token;
    const revokedTokens = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // Promotes exactly the setup that was verified, only if it is still
        // pending: a concurrent setup or enable makes this a conflict.
        // The confirming code's step counts as used, so it cannot also
        // satisfy the next sign-in or the disable endpoint.
        if (
          !(await userRepo.promotePendingTwoFactor(
            tx,
            user.id,
            pending.setupId,
            step,
          ))
        ) {
          throw alreadyEnabled();
        }
        const revokedSessions = await userRepo.revokeOtherSessions(
          tx,
          user.id,
          currentToken,
        );
        // Cross-organization delete through the SECURITY DEFINER function of
        // migration 0039; each token is audited in its own organization.
        const revoked = await tokenRepo.revokeAllForUser(tx, user.id);
        for (const token of revoked) {
          await auditRepo.logInOrganization(tx, token.organizationId, {
            actorId: user.id,
            action: "token.revoke",
            resourceType: "personal_access_token",
            resourceId: token.id,
            metadata: { reason: "2fa_enabled" },
          });
        }
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "auth.2fa.enable",
          resourceType: "user",
          resourceId: user.id,
          metadata: {
            revokedSessions,
            revokedTokens: revoked.length,
          },
        });
        return revoked.length;
      },
    );

    const response: TwoFactorEnableResponse = { success: true, revokedTokens };
    return c.json(response);
  });

  // Disable 2FA: requires a current TOTP code or an unused recovery code, so a
  // stolen session alone cannot remove the second factor.
  router.post("/2fa/disable", requireAuth, sessionUserLimit, async (c) => {
    const user = currentUser(c);
    const body = await c.req.json().catch(() => null);
    const parsed = TwoFactorDisableRequestSchema.safeParse(body);
    if (!parsed.success) throw invalidCode();

    const userRow = await userRepo.findById(sql, user.id);
    if (!userRow?.twoFactorEnabled) {
      throw new ConflictError({
        code: "TWO_FACTOR_NOT_ENABLED",
        detail: "Two-factor authentication is not enabled",
      });
    }

    const result = await verifySecondFactor(userRow, parsed.data.code);
    if (typeof result === "object") {
      return secondFactorLocked(c, result.lockedMs);
    }
    if (result === "invalid") throw invalidCode();
    // Verification may have migrated a legacy plaintext secret. Bind the
    // later update to the same factor, including that migration.
    const verifiedSecret = await verifiedFactorSecret(userRow);

    // AUTH-004: the last break-glass admin of an organization that requires
    // SSO keeps TOTP, or nobody there could sign in with a password if the
    // identity provider fails. PATs never reach /auth, so this is a session.
    // The check locks the user's organization rows, so it runs in the same
    // transaction as the change: two admins disabling 2FA at once are
    // serialized and the second one re-checks (#219).
    const session = (c.get as (key: string) => unknown)("session") as
      AuthSession | undefined;
    await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        if (
          session &&
          (await identityRepo.isLastBreakGlassAdmin(tx, session.token))
        ) {
          throw new SsoBreakGlassRequiredError();
        }
        if (!(await userRepo.disableTwoFactor(tx, user.id, verifiedSecret))) {
          throw invalidCode();
        }
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "auth.2fa.disable",
          resourceType: "user",
          resourceId: user.id,
        });
      },
    );

    return c.json({ success: true });
  });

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
