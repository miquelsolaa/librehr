// Cross-field and production-only checks on the raw env (superRefine body).
import { z } from "zod";
import { connectsAsNonRuntimeUser, databaseUser } from "@librehr/db/db-roles";
import { isStrictEnvelopeKey } from "@librehr/db/crypto/envelope-keys";
import {
  refineMalwareScanEnv,
  refineUnscannedAcknowledgement,
} from "./env-malware-scan.js";
import { refineStorageEnv } from "./env-storage.js";
import type { RawEnv } from "./env-shape.js";
import {
  DEV_ENVELOPE_MASTER_KEY,
  DEV_SECRET_VALUES,
  FILE_SECRETS,
  PROD_HINT,
  isLocalhostUrl,
} from "./env-values.js";

export function refineEnv(env: RawEnv, ctx: z.RefinementCtx): void {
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
  if (!isStrictEnvelopeKey(env.WEBHOOK_SECRET_KEY)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WEBHOOK_SECRET_KEY"],
      message: `must be base64 of exactly 32 bytes (${PROD_HINT})`,
    });
  }
  if (env.NODE_ENV !== "production") return;
  if (env.WEBHOOK_SECRET_KEY === env.ENVELOPE_MASTER_KEY) {
    // The point of a separate key is that the worker never holds this one.
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WEBHOOK_SECRET_KEY"],
      message: "must differ from ENVELOPE_MASTER_KEY",
    });
  }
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
}
