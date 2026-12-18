import fs from "node:fs";
import { z } from "zod";
import { DEV_WEBHOOK_SECRET_KEY, isStrictEnvelopeKey } from "@librehr/db";

// Webhook delivery settings (ADM-006, docs/guides/webhooks.md). The worker
// signs each delivery with the webhook's secret, sealed in the database with
// WEBHOOK_SECRET_KEY: the same key as the API, used for nothing else. The
// worker never receives ENVELOPE_MASTER_KEY and decrypts no other field.

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const WebhookEnvSchema = z.object({
  WEBHOOK_SECRET_KEY: optionalString,
  WEBHOOK_SECRET_KEY_FILE: optionalString,
  WEBHOOKS_ALLOW_PRIVATE: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  WEBHOOK_DELIVERY_RETENTION_DAYS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(90).default(7),
  ),
});

export interface WebhookEnv {
  /** Development only (refused in production): http:// and private hosts. */
  allowPrivate: boolean;
  /** Finished deliveries are purged this many days after completion. */
  retentionDays: number;
  /**
   * Opens webhook signing secrets. Undefined only outside production, where
   * the crypto layer falls back to the public development key.
   */
  secretKey: string | undefined;
}

/** Reads `<name>_FILE` when set; a path that points nowhere is fatal. */
function fromFile(name: string, path: string | undefined): string | undefined {
  if (!path) return undefined;
  if (!fs.existsSync(path)) {
    throw new Error(
      `Invalid worker environment: ${name}_FILE points to a file that does not exist`,
    );
  }
  const value = fs.readFileSync(path, "utf-8").trim();
  return value === "" ? undefined : value;
}

/**
 * Parses the webhook settings. Problems are returned (named by variable,
 * never by value) for the caller to report with the rest of the environment.
 */
export function parseWebhookEnv(
  input: Record<string, string | undefined>,
  isProd: boolean,
): { value: WebhookEnv; problems: string[] } {
  const parsed = WebhookEnvSchema.parse(input);
  const problems: string[] = [];
  // As in the API, `<NAME>_FILE` (Docker secrets) wins over `<NAME>`.
  const key =
    fromFile("WEBHOOK_SECRET_KEY", parsed.WEBHOOK_SECRET_KEY_FILE) ??
    parsed.WEBHOOK_SECRET_KEY;
  if (key !== undefined && !isStrictEnvelopeKey(key)) {
    problems.push(
      "WEBHOOK_SECRET_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)",
    );
  }
  if (isProd) {
    // Without the key no webhook secret opens and nothing is ever delivered.
    if (key === undefined) {
      problems.push(
        "WEBHOOK_SECRET_KEY (or WEBHOOK_SECRET_KEY_FILE) is required in production: set it to the API's value so webhook deliveries can be signed",
      );
    } else if (key === DEV_WEBHOOK_SECRET_KEY) {
      problems.push(
        "WEBHOOK_SECRET_KEY must not be the public development key",
      );
    }
    if (parsed.WEBHOOKS_ALLOW_PRIVATE) {
      problems.push(
        "WEBHOOKS_ALLOW_PRIVATE must not be enabled in production: webhooks may only target public https URLs",
      );
    }
  }
  return {
    value: {
      allowPrivate: parsed.WEBHOOKS_ALLOW_PRIVATE,
      retentionDays: parsed.WEBHOOK_DELIVERY_RETENTION_DAYS,
      secretKey: key,
    },
    problems,
  };
}
