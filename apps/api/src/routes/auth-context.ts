// Options and shared context of the auth route modules (split from auth.ts).
import type { Sql } from "postgres";
import type {
  AuditRepository,
  IdentityRepository,
  TokenRepository,
  UserRepository,
} from "@librehr/db";
import type { AuthPort } from "../ports/auth.js";
import type { SessionCookieOptions } from "../lib/session-cookie.js";
import type { MailPort } from "../ports/mail.js";
import type { EmailVerificationOptions } from "../lib/email-verification.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import type {
  resolveTwoFactorConfig,
  TwoFactorConfigInput,
} from "../lib/two-factor-config.js";
import type { challengeSecret } from "../lib/two-factor-challenge.js";

import type { AuthRateLimiters } from "./auth-rate-limits.js";
import type { AuthSessionHelpers } from "./auth-session.js";
import type { SecondFactorHelpers } from "./auth-second-factor.js";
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

/**
 * Everything the auth route modules share: repositories, cookie settings, the
 * rate limiters and the session and second-factor helpers, built once in
 * createAuthRoutes.
 */
export interface AuthRoutesContext {
  sql: Sql;
  authPort: AuthPort;
  options: AuthRouteOptions;
  userRepo: UserRepository;
  auditRepo: AuditRepository;
  tokenRepo: TokenRepository;
  identityRepo: IdentityRepository;
  cookieOptions: SessionCookieOptions;
  trustProxy: number;
  twoFactor: ReturnType<typeof resolveTwoFactorConfig>;
  store: RateLimitStore;
  signingSecret: ReturnType<typeof challengeSecret>;
  limits: AuthRateLimiters;
  session: AuthSessionHelpers;
  secondFactor: SecondFactorHelpers;
}
