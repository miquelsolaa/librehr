import fs from "node:fs";
import path from "node:path";
import { type EnvelopeKeyInput } from "@librehr/db/crypto/envelope-keys";
import {
  resolveSmtpTlsMode,
  type SmtpTlsMode,
} from "@librehr/db/outbound/smtp";
import type { S3StorageConfig } from "./adapters/storage-s3.js";
import { s3ConfigFrom } from "./env-storage.js";
import type { ClamAvConfig } from "./adapters/malware-scanner-clamav.js";
import { clamAvConfigFrom } from "./env-malware-scan.js";
import { refineEnv } from "./env-refine.js";
import { RawEnvObject } from "./env-shape.js";
import { FILE_VALUES, OPTIONAL_FILE_SECRETS } from "./env-values.js";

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

const RawEnvSchema = RawEnvObject.superRefine(refineEnv);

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
  /** Seals webhook signing secrets only (shared with the worker). */
  WEBHOOK_SECRET_KEY: string;
  SETUP_TOKEN?: string | undefined;
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER?: string | undefined;
  SMTP_PASS?: string | undefined;
  SMTP_FROM: string;
  /** Effective SMTP_TLS (see packages/db/src/outbound/smtp.ts). */
  SMTP_TLS: SmtpTlsMode;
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
    WEBHOOK_SECRET_KEY: parsed.WEBHOOK_SECRET_KEY,
    ...(parsed.SETUP_TOKEN ? { SETUP_TOKEN: parsed.SETUP_TOKEN } : {}),
    SMTP_HOST: parsed.SMTP_HOST,
    SMTP_PORT: parsed.SMTP_PORT,
    ...(parsed.SMTP_USER ? { SMTP_USER: parsed.SMTP_USER } : {}),
    ...(parsed.SMTP_PASS ? { SMTP_PASS: parsed.SMTP_PASS } : {}),
    SMTP_FROM: parsed.SMTP_FROM,
    SMTP_TLS: resolveSmtpTlsMode({
      explicit: parsed.SMTP_TLS,
      port: parsed.SMTP_PORT,
      production: parsed.NODE_ENV === "production",
    }),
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
