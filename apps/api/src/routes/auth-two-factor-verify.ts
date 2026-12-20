// Second-factor challenge verification at sign-in (AUTH-003), split from auth.ts.
import { Hono } from "hono";
import {
  TwoFactorVerifyRequestSchema,
  createProblemDetails,
} from "@librehr/contracts";
import { UnauthorizedError } from "../errors/index.js";
import {
  credentialFingerprint,
  loginEmailFingerprint,
  verifyChallengeToken,
} from "../lib/two-factor-challenge.js";
import type { AuthRoutesContext } from "./auth-context.js";
import { invalidCode } from "./auth-support.js";

export function registerTwoFactorVerifyRoute(
  router: Hono,
  ctx: AuthRoutesContext,
): void {
  const { authPort, userRepo, sql, signingSecret } = ctx;
  const { verifyIpLimit, verifyLimit } = ctx.limits;
  const { auditBreakGlass, issueSession } = ctx.session;
  const { verifySecondFactor, secondFactorLocked, verifiedFactorSecret } =
    ctx.secondFactor;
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
}
