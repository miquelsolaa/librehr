// Two-factor setup, enable and disable endpoints (AUTH-003), split from auth.ts.
import { Hono } from "hono";
import {
  TwoFactorEnableRequestSchema,
  TwoFactorDisableRequestSchema,
  createProblemDetails,
  type TwoFactorEnableResponse,
} from "@librehr/contracts";
import {
  generateTotpSecret,
  generateTotpUri,
  generateRecoveryCodes,
  matchTotpStep,
} from "@librehr/core";
import { withTenant } from "@librehr/db";
import type { AuthSession } from "../ports/auth.js";
import { requireAuth } from "../middleware/auth.js";
import { ConflictError, SsoBreakGlassRequiredError } from "../errors/index.js";
import { parseJsonBody } from "../lib/validate.js";
import type { AuthRoutesContext } from "./auth-context.js";
import { currentUser, invalidCode } from "./auth-support.js";

export function registerTwoFactorManageRoutes(
  router: Hono,
  ctx: AuthRoutesContext,
): void {
  const { sql, userRepo, auditRepo, tokenRepo, identityRepo, twoFactor } = ctx;
  const { sessionUserLimit } = ctx.limits;
  const { verifySecondFactor, secondFactorLocked, verifiedFactorSecret } =
    ctx.secondFactor;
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
}
