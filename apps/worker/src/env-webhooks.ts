import fs from "node:fs";
import { z } from "zod";
import {
  DEFAULT_ENVELOPE_KEY_ID,
  ENVELOPE_KEY_ID_PATTERN,
  isStrictEnvelopeKey,
  parseEnvelopePreviousKeys,
  type EnvelopeKeyConfig,
} from "@librehr/db";

// Webhook delivery settings (ADM-006, docs/guides/webhooks.md). The worker
// signs each delivery with the webhook's secret, which is envelope-sealed in
// the database, so it needs the same ENVELOPE_* keys as the API.

/** Public development key; the API has the same value (env-values.ts). */
const DEV_ENVELOPE_MASTER_KEY =
  "ZGV2X2VudmVsb3BlX21hc3Rlcl9rZXlfZm9yX2xvY2FsX2Rldg==";

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const WebhookEnvSchema = z.object({
  ENVELOPE_MASTER_KEY: optionalString,
  ENVELOPE_MASTER_KEY_FILE: optionalString,
  ENVELOPE_KEY_ID: optionalString.pipe(
    z.string().regex(ENVELOPE_KEY_ID_PATTERN).optional(),
  ),
  ENVELOPE_PREVIOUS_KEYS: optionalString,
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
   * Keys that open webhook signing secrets. Null when none is configured:
   * in development the crypto layer then uses the public development key;
   * in production deliveries fail as `secret_unreadable` and are retried.
   */
  envelope: EnvelopeKeyConfig | null;
}

/**
 * Parses the webhook settings. Problems that must stop a production worker
 * are returned (named by variable, never by value) for the caller to report
 * with the rest of the environment.
 */
export function parseWebhookEnv(
  input: Record<string, string | undefined>,
  isProd: boolean,
): { value: WebhookEnv; problems: string[] } {
  const parsed = WebhookEnvSchema.parse(input);
  const problems: string[] = [];
  let key = parsed.ENVELOPE_MASTER_KEY;
  if (parsed.ENVELOPE_MASTER_KEY_FILE) {
    if (!fs.existsSync(parsed.ENVELOPE_MASTER_KEY_FILE)) {
      throw new Error(
        "Invalid worker environment: ENVELOPE_MASTER_KEY_FILE points to a file that does not exist",
      );
    }
    key = fs.readFileSync(parsed.ENVELOPE_MASTER_KEY_FILE, "utf-8").trim();
  }
  let previous: EnvelopeKeyConfig["previous"] = [];
  try {
    previous = parseEnvelopePreviousKeys(parsed.ENVELOPE_PREVIOUS_KEYS ?? "");
  } catch {
    problems.push("ENVELOPE_PREVIOUS_KEYS is not a list of id:key pairs");
  }
  if (previous.some((k) => !isStrictEnvelopeKey(k.key))) {
    problems.push(
      "ENVELOPE_PREVIOUS_KEYS keys must be base64 of exactly 32 bytes",
    );
  }
  if (key !== undefined && key !== DEV_ENVELOPE_MASTER_KEY) {
    if (!isStrictEnvelopeKey(key)) {
      problems.push(
        "ENVELOPE_MASTER_KEY must be base64 of exactly 32 bytes (openssl rand -base64 32)",
      );
    }
  }
  if (isProd) {
    if (key === DEV_ENVELOPE_MASTER_KEY) {
      problems.push(
        "ENVELOPE_MASTER_KEY must not be the public development key",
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
      envelope:
        key === undefined
          ? null
          : {
              active: {
                id: parsed.ENVELOPE_KEY_ID ?? DEFAULT_ENVELOPE_KEY_ID,
                key,
              },
              previous,
            },
    },
    problems,
  };
}
