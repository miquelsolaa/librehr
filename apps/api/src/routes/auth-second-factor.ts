// Second-factor verification, per-account lockout and the locked response (AUTH-003), split from auth.ts.
import { type Context } from "hono";
import type { Sql } from "postgres";
import { createProblemDetails } from "@librehr/contracts";
import { hashRecoveryCode, matchTotpStep } from "@librehr/core";
import { UserRepository, type UserRow } from "@librehr/db";
import { FailureLockout } from "../lib/failure-lockout.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import { resolveTwoFactorConfig } from "../lib/two-factor-config.js";

import { invalidCode } from "./auth-support.js";
export function createSecondFactorHelpers(
  sql: Sql,
  userRepo: UserRepository,
  store: RateLimitStore,
  twoFactor: ReturnType<typeof resolveTwoFactorConfig>,
) {
  // Per-account lockout of second-factor checks (AUTH-003): the IP buckets
  // above do not stop a guesser that rotates IPs against one account.
  const secondFactorLockout = new FailureLockout({
    name: "auth.2fa",
    store,
    failureWindowMs: twoFactor.lockout.failureWindowMs,
    lockoutMs: twoFactor.lockout.lockoutMs,
  });
  const lockoutKey = (userId: string) => `user:${userId}`;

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
  return { verifySecondFactor, verifiedFactorSecret, secondFactorLocked };
}

export type SecondFactorHelpers = ReturnType<typeof createSecondFactorHelpers>;
