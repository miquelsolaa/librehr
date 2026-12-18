// Encryption, session and time-chain secrets (second fragment of the env schema).
import { z } from "zod";
import {
  ENVELOPE_KEY_ID_PATTERN,
  parseEnvelopePreviousKeys,
} from "@librehr/db/crypto/envelope-keys";
import {
  DEV_ENVELOPE_MASTER_KEY,
  DEV_SESSION_SECRET,
  DEV_TIME_CHAIN_KEY,
  DEV_WEBHOOK_SECRET_KEY,
} from "./env-values.js";
import { optionalString, secret } from "./env-primitives.js";

export const secretsEnvShape = {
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
  // Seals webhook signing secrets only (ADM-006), so the worker that signs
  // deliveries never needs ENVELOPE_MASTER_KEY.
  WEBHOOK_SECRET_KEY: secret(DEV_WEBHOOK_SECRET_KEY),
  // ORG-001: overrides the setup token derived from SESSION_SECRET.
  SETUP_TOKEN: z.preprocess(
    (v) => (typeof v === "string" ? v.trim() || undefined : v),
    z
      .string()
      .min(32, { message: "must be at least 32 characters" })
      .optional(),
  ),
};
