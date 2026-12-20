// Dependency and edge-config types of the API app, and the closed-default
// config resolver (split from app.ts).
import type { Sql } from "postgres";
import type { AuthPort } from "./ports/auth.js";
import type { MailPort } from "./ports/mail.js";
import type { StoragePort } from "./ports/storage.js";
import type { MalwareScannerPort } from "./ports/malware-scanner.js";
import { type GlobalRateLimitOptions } from "./middleware/global-rate-limit.js";
import type { RateLimitOverrides } from "./routes/rate-limit-overrides.js";
import { type TimeTrackingConfigInput } from "./lib/time-tracking-config.js";
import type { TwoFactorConfigInput } from "./lib/two-factor-config.js";
import type { EmailVerificationOptions } from "./lib/email-verification.js";
import type { ApiExtension } from "./extensions/types.js";
import type { LicenseState } from "@librehr/contracts";
import type { HostResolver } from "./lib/outbound-url.js";
import type { OutboundSender } from "./lib/outbound-request.js";
import type { OidcHttpClient } from "./lib/oidc-http.js";
import { type RateLimitStore } from "./lib/rate-limit-store.js";

export interface AppDependencies {
  sql: Sql;
  authPort: AuthPort;
  /**
   * Edition resolved at boot by `loadEdition` (LIC-001/002). Defaults to
   * Community with no Business extensions.
   */
  license?: LicenseState | undefined;
  /** Business extensions unlocked by `license` (ADR 0004). */
  extensions?: readonly ApiExtension[] | undefined;
  mailPort?: MailPort | undefined;
  storagePort?: StoragePort | undefined;
  /** DOC-004 upload scan; defaults to the no-op scanner. */
  malwareScanner?: MalwareScannerPort | undefined;
  /** From the validated env; 2FA challenges are refused without it. */
  sessionSecret?: string | undefined;
  /**
   * The operator's SETUP_TOKEN override (ORG-001). Unset derives the token
   * from `sessionSecret`; with neither, the setup wizard stays closed.
   */
  setupToken?: string | undefined;
  /**
   * HMAC key of the time-event chain (TIM-002), from the validated env.
   * Required in production; tests and local runs fall back to the dev key.
   */
  timeChainKey?: string | undefined;
  /** Overrides of the time-tracking policy defaults (clock window, kiosk lockout). */
  timeTracking?: TimeTrackingConfigInput | undefined;
  /**
   * Overrides of the TIM-006 export limits (tests): the employee-days cap
   * (default OFFICIAL_EXPORT_MAX_EMPLOYEE_DAYS) and the rate limit (default
   * 10 per minute per user), and the employee picker's rate limit (default
   * 60 per minute per user).
   */
  timeExport?:
    | {
        maxEmployeeDays?: number | undefined;
        rateLimit?: { windowMs: number; max: number } | undefined;
        pickerRateLimit?: { windowMs: number; max: number } | undefined;
        /** Background export cap (default OFFICIAL_EXPORT_ASYNC_MAX_EMPLOYEE_DAYS). */
        asyncMaxEmployeeDays?: number | undefined;
        /** Rate limit of /v1/time/exports (default 30 per minute per user). */
        jobsRateLimit?: { windowMs: number; max: number } | undefined;
      }
    | undefined;
  /** Per-route rate limit overrides (tests); see RateLimitOverrides. */
  rateLimits?: RateLimitOverrides | undefined;
  /** Overrides of the password reset limits (AUTH-001, tests). */
  passwordReset?:
    { maxLinksPerAccountPerHour?: number | undefined } | undefined;
  /**
   * Overrides of the email verification defaults (AUTH-001): links per
   * account per hour (3) and link lifetime (24 h); see
   * lib/email-verification.ts.
   */
  emailVerification?: EmailVerificationOptions | undefined;
  /**
   * Store of rate limits and lockouts. Defaults to the shared Postgres store
   * on `sql`, keyed with `sessionSecret`; tests inject one with its own key
   * prefix or clock.
   */
  rateLimitStore?: RateLimitStore | undefined;
  /** Overrides of the 2FA defaults (AUTH-003); see lib/two-factor-config.ts. */
  twoFactor?: TwoFactorConfigInput | undefined;
  /** NODE_ENV from the validated env: production always sets Secure cookies. */
  nodeEnv?: "development" | "test" | "production" | undefined;
  /** TRUST_PROXY from the validated env (trusted reverse-proxy hops). */
  trustProxy?: number | undefined;
  /** REPORT_MIN_GROUP_SIZE (RPT-001 absence suppression). */
  reportMinGroupSize?: number | undefined;
  /**
   * API-wide ceiling per user and per anonymous address, from
   * API_RATE_LIMIT_USER_PER_MIN and API_RATE_LIMIT_IP_PER_MIN (index.ts).
   * Unset (tests) mounts no ceiling.
   */
  globalRateLimit?:
    | Pick<GlobalRateLimitOptions, "userPerMinute" | "ipPerMinute" | "now">
    | undefined;
  /** Edge settings from the validated env; see `resolveAppConfig`. */
  config?: Partial<AppConfig> | undefined;
}

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  /** Public web app URL (APP_URL); always an allowed CORS origin. */
  appUrl: string | undefined;
  /** CORS_ORIGINS. */
  corsOrigins: string[];
  /** Public API base URL (BETTER_AUTH_URL), used for the SSO redirect URI. */
  publicApiUrl: string;
  /** WEBHOOKS_ALLOW_PRIVATE (never true in production; env.ts refuses it). */
  webhooksAllowPrivate: boolean;
  /** DNS resolver for outbound URL checks; tests inject a fake. */
  resolveHost: HostResolver | undefined;
  /** Sender for outbound webhook requests; tests inject a fake. */
  sendWebhook: OutboundSender | undefined;
  /**
   * HTTP client for identity providers (AUTH-004); tests inject an
   * in-process fake. Defaults to the guarded client of lib/oidc-http.ts.
   */
  oidcHttp: OidcHttpClient | undefined;
}

/**
 * Fills unset settings with closed defaults: an unknown NODE_ENV is treated
 * as production and webhooks must target public https URLs.
 * `fallbackNodeEnv` is the top-level `nodeEnv` dependency, when given.
 */
export function resolveAppConfig(
  config: Partial<AppConfig> = {},
  fallbackNodeEnv?: AppConfig["nodeEnv"],
): AppConfig {
  const envNode = process.env["NODE_ENV"];
  const nodeEnv =
    config.nodeEnv ??
    fallbackNodeEnv ??
    (envNode === "development" || envNode === "test" ? envNode : "production");
  return {
    nodeEnv,
    appUrl: config.appUrl,
    corsOrigins: config.corsOrigins ?? [],
    publicApiUrl: config.publicApiUrl ?? "http://localhost:3001",
    webhooksAllowPrivate:
      nodeEnv !== "production" && (config.webhooksAllowPrivate ?? false),
    resolveHost: config.resolveHost,
    sendWebhook: config.sendWebhook,
    oidcHttp: config.oidcHttp,
  };
}
