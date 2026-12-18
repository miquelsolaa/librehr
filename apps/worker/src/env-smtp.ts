import { z } from "zod";
import {
  resolveSmtpTlsMode,
  SMTP_TLS_MODES,
  type SmtpTlsMode,
} from "@librehr/db/outbound/smtp";

// Outbound mail settings (email.send and NOT-001 notices). Same variables
// and the same TLS rules as the API (apps/api/src/env-shape-runtime.ts).

/** Local-only default. Never applied when NODE_ENV=production. */
const DEV_SMTP_HOST = "localhost";

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const SmtpEnvSchema = z.object({
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  SMTP_FROM: z.string().default("LibreHR <noreply@librehr.local>"),
  SMTP_TLS: optionalString.pipe(z.enum(SMTP_TLS_MODES).optional()),
});

export interface SmtpConfig {
  host: string;
  port: number;
  tls: SmtpTlsMode;
  user?: string;
  pass?: string;
  from: string;
}

/**
 * Parses the SMTP settings. Returns null when no relay is configured
 * (production without SMTP_HOST). Problems are named by variable, never by
 * value, for the caller to report with the rest of the environment.
 */
export function parseSmtpEnv(
  input: Record<string, string | undefined>,
  isProd: boolean,
): { value: SmtpConfig | null; problems: string[] } {
  const result = SmtpEnvSchema.safeParse(input);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((i) => i.path[0]))];
    return {
      value: null,
      problems: names.map((name) =>
        name === "SMTP_TLS"
          ? `SMTP_TLS must be one of ${SMTP_TLS_MODES.join(", ")}`
          : `${String(name)} is invalid`,
      ),
    };
  }
  const parsed = result.data;
  const problems: string[] = [];
  if (isProd) {
    for (const key of ["SMTP_USER", "SMTP_PASS"] as const) {
      if (parsed[key]?.includes("dev_password")) {
        problems.push(`${key} contains a development password (dev_password)`);
      }
    }
  }
  const host = parsed.SMTP_HOST ?? (isProd ? undefined : DEV_SMTP_HOST);
  if (!host) return { value: null, problems };
  return {
    value: {
      host,
      port: parsed.SMTP_PORT,
      tls: resolveSmtpTlsMode({
        explicit: parsed.SMTP_TLS,
        port: parsed.SMTP_PORT,
        production: isProd,
      }),
      from: parsed.SMTP_FROM,
      ...(parsed.SMTP_USER ? { user: parsed.SMTP_USER } : {}),
      ...(parsed.SMTP_PASS ? { pass: parsed.SMTP_PASS } : {}),
    },
    problems,
  };
}
