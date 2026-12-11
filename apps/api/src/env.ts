import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { DEFAULT_REPORT_MIN_GROUP_SIZE } from "@librehr/contracts";
import { connectsAsNonRuntimeUser, databaseUser } from "@librehr/db/db-roles";
import {
  ENVELOPE_KEY_ID_PATTERN,
  isStrictEnvelopeKey,
  parseEnvelopePreviousKeys,
  type EnvelopeKeyInput,
} from "@librehr/db/crypto/envelope-keys";
import {
  DEFAULT_GLOBAL_IP_PER_MIN,
  DEFAULT_GLOBAL_USER_PER_MIN,
} from "./middleware/global-rate-limit.js";
import type { S3StorageConfig } from "./adapters/storage-s3.js";
import {
  refineStorageEnv,
  s3ConfigFrom,
  storageEnvShape,
} from "./env-storage.js";
import type { ClamAvConfig } from "./adapters/malware-scanner-clamav.js";
import {
  clamAvConfigFrom,
  malwareScanEnvShape,
  refineMalwareScanEnv,
  refineUnscannedAcknowledgement,
} from "./env-malware-scan.js";

function tryLoadEnv(): void {
  if (typeof process.loadEnvFile === "function") {
    const candidates = [
      path.resolve(process.cwd(), ".env"),
      path.resolve(process.cwd(), "../../.env"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        try {
          process.loadEnvFile(c);
          break;
        } catch {
          // ignore unparseable env file
        }
      }
    }
  }
}

// Development-only defaults. They are public (they live in the repo), so
// production must never run with them; see the superRefine below.
const DEV_DATABASE_URL =
  "postgres://librehr_app:librehr_dev_password@localhost:5432/librehr";
const DEV_DATABASE_MIGRATION_URL =
  "postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr";
const DEV_BETTER_AUTH_SECRET =
  "dev_auth_secret_must_be_changed_in_production_min_32_chars";
const DEV_ENVELOPE_MASTER_KEY =
  "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==";
const DEV_SESSION_SECRET =
  "dev_session_secret_must_be_changed_in_production_32";
const DEV_TIME_CHAIN_KEY =
  "dev_time_chain_key_must_be_changed_in_production_32";

/** Secrets that may also be provided as `<NAME>_FILE` (Docker secrets). */
const FILE_SECRETS = [
  "BETTER_AUTH_SECRET",
  "ENVELOPE_MASTER_KEY",
  "SESSION_SECRET",
  "TIME_CHAIN_KEY",
] as const;

/** Optional secrets that also accept `<NAME>_FILE`; they have no default. */
const OPTIONAL_FILE_SECRETS = [
  "SETUP_TOKEN",
  "STORAGE_S3_SECRET_ACCESS_KEY",
] as const;

const DEV_SECRET_VALUES: Record<(typeof FILE_SECRETS)[number], string> = {
  BETTER_AUTH_SECRET: DEV_BETTER_AUTH_SECRET,
  ENVELOPE_MASTER_KEY: DEV_ENVELOPE_MASTER_KEY,
  SESSION_SECRET: DEV_SESSION_SECRET,
  TIME_CHAIN_KEY: DEV_TIME_CHAIN_KEY,
};

// Decrypt-only keys after a rotation; a list, so it is not one of the 32+
// character secrets above, but it may come from a file all the same.
const FILE_VALUES = [...FILE_SECRETS, "ENVELOPE_PREVIOUS_KEYS"] as const;

const PROD_HINT = "generate one with `openssl rand -base64 32`";

const DEV_BETTER_AUTH_URL = "http://localhost:3001";
const DEV_APP_URL = "http://localhost:3000";

function isLocalhostUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  } catch {
    return false;
  }
}

// Compose often passes `VAR=` for unset values; treat empty as missing so
// the dev default (or the production check) applies.
const optionalString = z.preprocess(
  (v) => (v === "" ? undefined : v),
  z.string().optional(),
);
// Explicit opt-in flags: only "true"/"1" enable them; unset means off.
const booleanFlag = z.preprocess(
  (v) => (typeof v === "string" ? v.trim().toLowerCase() : v),
  z
    .enum(["true", "false", "1", "0", ""])
    .optional()
    .transform((v) => v === "true" || v === "1"),
);
// An origin is scheme://host[:port]. A path never matches the browser's
// Origin header, so it is rejected as a misconfiguration.
function asOrigin(value: string): string | null {
  try {
    const u = new URL(value);
    const ok =
      (u.protocol === "https:" || u.protocol === "http:") &&
      u.origin === value.replace(/\/$/, "");
    return ok ? u.origin : null;
  } catch {
    return null;
  }
}
const origin = z.string().transform((v, ctx) => {
  const parsed = asOrigin(v);
  if (!parsed) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "must be an http(s) origin without a path",
    });
    return z.NEVER;
  }
  return parsed;
});
const originList = z.preprocess(
  (v) =>
    typeof v === "string"
      ? v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : v,
  z.array(origin).default([]),
);

const secret = (devDefault: string) =>
  z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .min(32, { message: "must be at least 32 characters" })
      .default(devDefault),
  );

/** A per-minute request limit: a whole number >= 0, where 0 means off. */
const perMinuteLimit = (fallback: number) =>
  z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(0).max(1_000_000).default(fallback),
  );

const RawEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().default(3001),
    DATABASE_URL: z.string().min(1).default(DEV_DATABASE_URL),
    DATABASE_MIGRATION_URL: z
      .string()
      .min(1)
      .default(DEV_DATABASE_MIGRATION_URL),
    BETTER_AUTH_SECRET: secret(DEV_BETTER_AUTH_SECRET),
    BETTER_AUTH_URL: z.string().default(DEV_BETTER_AUTH_URL),
    // Public URL of the web app, normalised to an origin: it is always an
    // allowed CORS origin.
    APP_URL: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().default(DEV_APP_URL).pipe(origin),
    ),
    // Only used to recognise the bootstrap superuser in DATABASE_URL.
    POSTGRES_USER: optionalString,
    ENVELOPE_MASTER_KEY: secret(DEV_ENVELOPE_MASTER_KEY),
    // Id of the active key, written into every new ciphertext (EMP-004).
    ENVELOPE_KEY_ID: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z
        .string()
        .regex(ENVELOPE_KEY_ID_PATTERN, {
          message:
            "must be 1-32 letters, digits, '.', '_' or '-' (for example v2)",
        })
        .default("v1"),
    ),
    // Keys rotated out, as `id:key,id:key`: they still decrypt older values.
    ENVELOPE_PREVIOUS_KEYS: optionalString.transform((v, ctx) => {
      if (!v) return [];
      try {
        return parseEnvelopePreviousKeys(v);
      } catch (err) {
        // The parser's messages never contain key material.
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : "is malformed",
        });
        return z.NEVER;
      }
    }),
    SESSION_SECRET: secret(DEV_SESSION_SECRET),
    TIME_CHAIN_KEY: secret(DEV_TIME_CHAIN_KEY),
    // ORG-001: overrides the setup token derived from SESSION_SECRET.
    SETUP_TOKEN: z.preprocess(
      (v) => (typeof v === "string" ? v.trim() || undefined : v),
      z
        .string()
        .min(32, { message: "must be at least 32 characters" })
        .optional(),
    ),
    SMTP_HOST: z.string().default("localhost"),
    SMTP_PORT: z.coerce.number().default(1025),
    SMTP_USER: optionalString,
    SMTP_PASS: optionalString,
    SMTP_FROM: z.string().default("LibreHR <noreply@librehr.local>"),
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
    // DOC-004 document storage (local disk or S3-compatible), env-storage.ts.
    ...storageEnvShape,
    // DOC-004 malware scan hook (off by default), env-malware-scan.ts.
    ...malwareScanEnvShape,
  })
  .superRefine((env, ctx) => {
    refineStorageEnv(env, ctx);
    refineMalwareScanEnv(env, ctx);
    refineUnscannedAcknowledgement(env, ctx);
    for (const key of ["DATABASE_URL", "DATABASE_MIGRATION_URL"] as const) {
      if (databaseUser(env[key]) === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message:
            "is not a valid postgres:// URL; URL-encode special characters in the user name and password (e.g. `/` as %2F, `+` as %2B, `@` as %40)",
        });
      }
    }
    if (env.ENVELOPE_PREVIOUS_KEYS.some((k) => k.id === env.ENVELOPE_KEY_ID)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENVELOPE_PREVIOUS_KEYS"],
        message:
          "must not reuse the active ENVELOPE_KEY_ID; give the new key a new id",
      });
    }
    // Refused here, at start-up, rather than at the first decrypt.
    if (env.ENVELOPE_PREVIOUS_KEYS.some((k) => !isStrictEnvelopeKey(k.key))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENVELOPE_PREVIOUS_KEYS"],
        message:
          "every previous key must be base64 of exactly 32 bytes (`openssl rand -base64 32`)",
      });
    }
    if (env.NODE_ENV !== "production") return;
    for (const key of FILE_SECRETS) {
      if (env[key] === DEV_SECRET_VALUES[key]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `is missing or uses the public development default; set ${key} (or ${key}_FILE) to a unique value in production (${PROD_HINT})`,
        });
      }
    }
    if (
      env.ENVELOPE_MASTER_KEY !== DEV_ENVELOPE_MASTER_KEY &&
      !isStrictEnvelopeKey(env.ENVELOPE_MASTER_KEY)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ENVELOPE_MASTER_KEY"],
        message: `must be base64 of exactly 32 bytes (${PROD_HINT})`,
      });
    }
    if (env.LIBREHR_LICENSE_PUBLIC_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["LIBREHR_LICENSE_PUBLIC_KEY"],
        message:
          "must not be set in production: licence keys are verified against the embedded LibreHR public key",
      });
    }
    if (env.WEBHOOKS_ALLOW_PRIVATE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["WEBHOOKS_ALLOW_PRIVATE"],
        message:
          "must not be enabled in production: webhooks may only target public https URLs",
      });
    }
    for (const key of ["DATABASE_URL", "DATABASE_MIGRATION_URL"] as const) {
      if (env[key].includes("dev_password")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `is missing or contains a development password; set ${key} with a real password in production`,
        });
      }
    }
    if (
      connectsAsNonRuntimeUser(env.DATABASE_URL, {
        privilegedUrls: [env.DATABASE_MIGRATION_URL],
        postgresUser: env.POSTGRES_USER,
      })
    ) {
      // Never echo the user name: name the variable and the expected role.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message:
          "connects as the owner/migration or bootstrap role; the API must connect as the runtime role (librehr_app) so row-level security applies",
      });
    }
    for (const key of ["BETTER_AUTH_URL", "APP_URL"] as const) {
      if (isLocalhostUrl(env[key])) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `is missing or points to localhost; set ${key} to the public URL in production`,
        });
      }
    }
  });

export interface ApiEnv {
  NODE_ENV: "development" | "test" | "production";
  PORT: number;
  DATABASE_URL: string;
  DATABASE_MIGRATION_URL: string;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  APP_URL: string;
  ENVELOPE_MASTER_KEY: string;
  ENVELOPE_KEY_ID: string;
  ENVELOPE_PREVIOUS_KEYS: EnvelopeKeyInput[];
  SESSION_SECRET: string;
  TIME_CHAIN_KEY: string;
  SETUP_TOKEN?: string | undefined;
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER?: string | undefined;
  SMTP_PASS?: string | undefined;
  SMTP_FROM: string;
  LOG_LEVEL: string;
  CORS_ORIGINS: string[];
  WEBHOOKS_ALLOW_PRIVATE: boolean;
  TRUST_PROXY: number;
  REPORT_MIN_GROUP_SIZE: number;
  DATABASE_POOL_MAX: number;
  API_RATE_LIMIT_USER_PER_MIN: number;
  API_RATE_LIMIT_IP_PER_MIN: number;
  STORAGE_DRIVER: "local" | "s3";
  STORAGE_LOCAL_DIR: string;
  /** Set when STORAGE_DRIVER=s3. */
  STORAGE_S3?: S3StorageConfig | undefined;
  MALWARE_SCANNER: "none" | "clamav";
  /** Set when MALWARE_SCANNER=clamav. */
  CLAMAV?: ClamAvConfig | undefined;
  LIBREHR_LICENSE_KEY?: string | undefined;
  LIBREHR_LICENSE_PUBLIC_KEY?: string | undefined;
}

/**
 * Replaces `<NAME>` with the contents of `<NAME>_FILE` when the latter is set.
 * A `_FILE` that points nowhere is a deployment error, so it fails loudly
 * instead of silently falling back to a default.
 */
function resolveFileSecrets(
  input: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const resolved = { ...input };
  for (const key of [...FILE_VALUES, ...OPTIONAL_FILE_SECRETS]) {
    const filePath = input[`${key}_FILE`];
    if (!filePath) continue;
    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Invalid API environment configuration: ${key}_FILE points to a file that does not exist`,
      );
    }
    resolved[key] = fs.readFileSync(filePath, "utf-8").trim();
  }
  return resolved;
}

export function loadEnv(envInput?: Record<string, string | undefined>): ApiEnv {
  if (!envInput) {
    tryLoadEnv();
  }
  const input = resolveFileSecrets(envInput ?? process.env);
  const result = RawEnvSchema.safeParse(input);
  if (!result.success) {
    // Only paths and our own messages: never echo the offending values.
    const details = result.error.issues
      .map((issue) => `- ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid API environment configuration:\n${details}`);
  }
  const parsed = result.data;
  const s3 = s3ConfigFrom(parsed);
  const clamAv = clamAvConfigFrom(parsed);

  return {
    NODE_ENV: parsed.NODE_ENV,
    PORT: parsed.PORT,
    DATABASE_URL: parsed.DATABASE_URL,
    DATABASE_MIGRATION_URL: parsed.DATABASE_MIGRATION_URL,
    BETTER_AUTH_SECRET: parsed.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: parsed.BETTER_AUTH_URL,
    APP_URL: parsed.APP_URL,
    ENVELOPE_MASTER_KEY: parsed.ENVELOPE_MASTER_KEY,
    ENVELOPE_KEY_ID: parsed.ENVELOPE_KEY_ID,
    ENVELOPE_PREVIOUS_KEYS: parsed.ENVELOPE_PREVIOUS_KEYS,
    SESSION_SECRET: parsed.SESSION_SECRET,
    TIME_CHAIN_KEY: parsed.TIME_CHAIN_KEY,
    ...(parsed.SETUP_TOKEN ? { SETUP_TOKEN: parsed.SETUP_TOKEN } : {}),
    SMTP_HOST: parsed.SMTP_HOST,
    SMTP_PORT: parsed.SMTP_PORT,
    ...(parsed.SMTP_USER ? { SMTP_USER: parsed.SMTP_USER } : {}),
    ...(parsed.SMTP_PASS ? { SMTP_PASS: parsed.SMTP_PASS } : {}),
    SMTP_FROM: parsed.SMTP_FROM,
    LOG_LEVEL: parsed.LOG_LEVEL,
    CORS_ORIGINS: parsed.CORS_ORIGINS,
    WEBHOOKS_ALLOW_PRIVATE: parsed.WEBHOOKS_ALLOW_PRIVATE,
    TRUST_PROXY: parsed.TRUST_PROXY,
    REPORT_MIN_GROUP_SIZE: parsed.REPORT_MIN_GROUP_SIZE,
    DATABASE_POOL_MAX: parsed.DATABASE_POOL_MAX,
    API_RATE_LIMIT_USER_PER_MIN: parsed.API_RATE_LIMIT_USER_PER_MIN,
    API_RATE_LIMIT_IP_PER_MIN: parsed.API_RATE_LIMIT_IP_PER_MIN,
    STORAGE_DRIVER: parsed.STORAGE_DRIVER,
    STORAGE_LOCAL_DIR: parsed.STORAGE_LOCAL_DIR,
    ...(s3 ? { STORAGE_S3: s3 } : {}),
    MALWARE_SCANNER: parsed.MALWARE_SCANNER,
    ...(clamAv ? { CLAMAV: clamAv } : {}),
    ...(parsed.LIBREHR_LICENSE_KEY
      ? { LIBREHR_LICENSE_KEY: parsed.LIBREHR_LICENSE_KEY }
      : {}),
    ...(parsed.LIBREHR_LICENSE_PUBLIC_KEY
      ? { LIBREHR_LICENSE_PUBLIC_KEY: parsed.LIBREHR_LICENSE_PUBLIC_KEY }
      : {}),
  };
}
