// Mail, logging, proxy, limits and licence settings (third fragment of the env schema).
import { z } from "zod";
import { SMTP_TLS_MODES } from "@librehr/db/outbound/smtp";
import { DEFAULT_REPORT_MIN_GROUP_SIZE } from "@librehr/contracts";
import {
  DEFAULT_GLOBAL_IP_PER_MIN,
  DEFAULT_GLOBAL_USER_PER_MIN,
} from "./middleware/global-rate-limit.js";
import {
  booleanFlag,
  optionalString,
  originList,
  perMinuteLimit,
} from "./env-primitives.js";

export const runtimeEnvShape = {
  SMTP_HOST: z.string().default("localhost"),
  SMTP_PORT: z.coerce.number().default(1025),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  SMTP_FROM: z.string().default("LibreHR <noreply@librehr.local>"),
  // starttls | implicit | none; unset: implicit on port 465, otherwise
  // starttls in production and opportunistic STARTTLS elsewhere.
  SMTP_TLS: optionalString.pipe(z.enum(SMTP_TLS_MODES).optional()),
  LOG_LEVEL: z.string().default("info"),
  /** Further allowed CORS origins, comma-separated. */
  CORS_ORIGINS: originList,
  // SSO_ENABLED (AUTH-004) is no longer read: the licence alone gates
  // single sign-on. Left in an env file it is ignored, never refused.
  /** Development only: lets webhooks target http:// and private hosts. */
  WEBHOOKS_ALLOW_PRIVATE: booleanFlag,
  /** LIC-002: LibreHR Business licence key; unset runs as Community. */
  LIBREHR_LICENSE_KEY: optionalString,
  /**
   * Development only: verifies licence keys against this Ed25519 public key
   * (PEM) instead of the embedded one; refused in production.
   */
  LIBREHR_LICENSE_PUBLIC_KEY: optionalString,
  // Number of reverse proxies in front of the API that append to
  // X-Forwarded-For (1 behind the bundled Caddy). 0 ignores the header and
  // rate-limits by socket address; never set it higher than the real hop
  // count, or clients can spoof their IP.
  TRUST_PROXY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(0).max(10).default(0),
  ),
  // API-wide ceiling (requests per minute, per API replica) per signed-in
  // user and per anonymous client address; 0 turns that ceiling off.
  API_RATE_LIMIT_USER_PER_MIN: perMinuteLimit(DEFAULT_GLOBAL_USER_PER_MIN),
  API_RATE_LIMIT_IP_PER_MIN: perMinuteLimit(DEFAULT_GLOBAL_IP_PER_MIN),
  // RPT-001: smallest department whose absence figures the HR summary
  // shows; smaller groups are suppressed so aggregates cannot point at
  // one person's sick or parental leave.
  REPORT_MIN_GROUP_SIZE: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(DEFAULT_REPORT_MIN_GROUP_SIZE),
  ),
  // Connections this API process keeps to Postgres at most. Every replica
  // has its own pool: replicas x this value must fit max_connections.
  DATABASE_POOL_MAX: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(500).default(20),
  ),
};
