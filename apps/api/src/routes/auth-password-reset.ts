// Password reset endpoints (AUTH-001), split from auth.ts.
import { Hono } from "hono";
import {
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
} from "@librehr/contracts";
import { createRateLimiter } from "../middleware/rate-limit.js";
import { ValidationError } from "../errors/index.js";
import { logger } from "../middleware/logger.js";
import {
  createPasswordResetToken,
  passwordResetEmail,
  resetPasswordWithToken,
} from "../lib/password-reset.js";
import type { AuthRoutesContext } from "./auth-context.js";
import { minute } from "./auth-rate-limits.js";
import { bodyField } from "./auth-support.js";

export function registerPasswordResetRoutes(
  router: Hono,
  ctx: AuthRoutesContext,
): void {
  const { sql, options, store, trustProxy } = ctx;
  const { perIp } = ctx.limits;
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
}
