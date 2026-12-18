import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { connectsAsNonRuntimeUser } from "@librehr/db/db-roles";
import {
  SCHEDULED_JOBS,
  SCHEDULER_MAX_GRACE_MINUTES,
  type ScheduledJob,
} from "@librehr/core";
import { DEFAULT_HEARTBEAT_FILE } from "./lib/heartbeat.js";
import { parseWebhookEnv, type WebhookEnv } from "./env-webhooks.js";

/** Local-only defaults. Never applied when NODE_ENV=production. */
const DEV_DEFAULTS = {
  DATABASE_URL:
    "postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr",
  SMTP_HOST: "localhost",
  // Public: matches the API's development default so local chains verify.
  TIME_CHAIN_KEY: "dev_time_chain_key_must_be_changed_in_production_32",
} as const;

/**
 * Jobs scheduled when SCHEDULER_JOBS is empty. `leave.accrue` is opt-in: its
 * first run does not subtract manual `adjustment` ledger entries, so turning
 * it on silently on an upgraded install could credit days twice.
 */
export const DEFAULT_SCHEDULER_JOBS: readonly ScheduledJob[] =
  SCHEDULED_JOBS.filter((job) => job !== "leave.accrue");

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const RawEnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  // pg-boss creates and owns its schema, so it connects with the migration
  // role when available (decision D3). Job handlers never use this URL.
  DATABASE_MIGRATION_URL: optionalString,
  DATABASE_URL: optionalString,
  // Job handlers' role, librehr_worker (NOBYPASSRLS, migration 0051).
  // Required in production; elsewhere it falls back to the pg-boss URL.
  WORKER_DATABASE_URL: optionalString,
  // Bootstrap superuser of the Postgres container; refused for handlers.
  POSTGRES_USER: optionalString,
  LOG_LEVEL: z.string().default("info"),
  SMTP_HOST: optionalString,
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_USER: optionalString,
  SMTP_PASS: optionalString,
  SMTP_FROM: z.string().default("LibreHR <noreply@librehr.local>"),
  NOTICE_EMAIL_TTL_HOURS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(168).default(72),
  ),
  // Same key as the API: the audit.verify-chain job recomputes the HMACs.
  TIME_CHAIN_KEY: optionalString,
  TIME_CHAIN_KEY_FILE: optionalString,
  // Job scheduler (issue #115); see docs/guides/job-scheduler.md.
  SCHEDULER_ENABLED: z
    .enum(["true", "false", ""])
    .default("true")
    .transform((v) => v !== "false"),
  // Five-field cron in UTC: minute hour day-of-month month day-of-week.
  SCHEDULER_TICK_CRON: z
    .string()
    .trim()
    .regex(/^[\d*/,-]+(\s+[\d*/,-]+){4}$/, "five-field cron expression")
    .default("*/15 * * * *"),
  SCHEDULER_GRACE_MINUTES: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(0).max(SCHEDULER_MAX_GRACE_MINUTES).default(30),
  ),
  // Comma-separated subset of the scheduled jobs; empty means the defaults
  // (every job except leave.accrue, which is opt-in).
  SCHEDULER_JOBS: optionalString.pipe(
    z
      .string()
      .transform((v) => [...new Set(v.split(",").map((j) => j.trim()))])
      .pipe(z.array(z.enum(SCHEDULED_JOBS)).min(1))
      .optional(),
  ),
  // Background time exports (TIM-006, issue #38). The files are stored in
  // the database (time_export_files), so no directory is configured.
  TIME_EXPORT_FILE_TTL_HOURS: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(720).default(168),
  ),
  TIME_EXPORT_MAX_FILE_MB: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.coerce.number().int().min(1).max(1024).default(100),
  ),
  // Retention enforcement (ADM-005). Off: every retention.enforce run only
  // reports, whatever organizations enabled. Periods are pending counsel.
  RETENTION_ENFORCEMENT_ENABLED: z
    .enum(["true", "false", ""])
    .default("false")
    .transform((v) => v === "true"),
  // Liveness file read by the container healthcheck (healthcheck.mjs reads
  // the same variable); see src/lib/heartbeat.ts.
  WORKER_HEARTBEAT_FILE: optionalString,
});

export interface SmtpConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
}

export interface WorkerEnv {
  NODE_ENV: "development" | "test" | "production";
  /** pg-boss only: the owner role, which owns the pgboss schema. */
  QUEUE_DATABASE_URL: string;
  /** Job handlers: librehr_worker in production, bound by RLS. */
  RUNTIME_DATABASE_URL: string;
  LOG_LEVEL: string;
  NOTICE_EMAIL_TTL_HOURS: number;
  /** HMAC key of the time-event chain (TIM-002); required in production. */
  TIME_CHAIN_KEY: string;
  /** null when SMTP is not configured: email jobs then fail instead of being dropped. */
  SMTP: SmtpConfig | null;
  SCHEDULER: {
    enabled: boolean;
    tickCron: string;
    graceMinutes: number;
    jobs: readonly ScheduledJob[];
  };
  TIME_EXPORT: {
    /** How long a finished export can be downloaded (default 7 days). */
    fileTtlHours: number;
    /** Exports larger than this fail instead of being stored. */
    maxFileBytes: number;
  };
  /** File touched on each successful liveness check (container healthcheck). */
  HEARTBEAT_FILE: string;
  /**
   * Instance switch for retention enforcement (ADM-005, default off). While
   * off, retention runs only report.
   */
  RETENTION_ENFORCEMENT_ENABLED: boolean;
  /** Webhook delivery (ADM-006); see env-webhooks.ts. */
  WEBHOOKS: WebhookEnv;
}

function isPostgresUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "postgres:" || protocol === "postgresql:";
  } catch {
    return false;
  }
}

function tryLoadEnvFile(): void {
  if (typeof process.loadEnvFile !== "function") return;
  for (const c of [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ]) {
    if (fs.existsSync(c)) {
      try {
        process.loadEnvFile(c);
        return;
      } catch {
        // An unparseable file is ignored; the schema below still validates the result.
      }
    }
  }
}

/**
 * Parses and validates the worker environment. In production every dev default is disabled
 * and any value that still contains `dev_password` is rejected, so a misconfigured deployment
 * refuses to start instead of running against development credentials.
 * Error messages name variables only, never their values.
 */
export function loadWorkerEnv(
  envInput?: Record<string, string | undefined>,
): WorkerEnv {
  if (!envInput) tryLoadEnvFile();
  const parsed = RawEnvSchema.parse(envInput ?? process.env);
  const isProd = parsed.NODE_ENV === "production";
  const webhooks = parseWebhookEnv(envInput ?? process.env, isProd);

  let timeChainKey = parsed.TIME_CHAIN_KEY;
  if (parsed.TIME_CHAIN_KEY_FILE) {
    if (!fs.existsSync(parsed.TIME_CHAIN_KEY_FILE)) {
      throw new Error(
        "Invalid worker environment: TIME_CHAIN_KEY_FILE points to a file that does not exist",
      );
    }
    timeChainKey = fs.readFileSync(parsed.TIME_CHAIN_KEY_FILE, "utf-8").trim();
  }

  for (const key of [
    "DATABASE_MIGRATION_URL",
    "DATABASE_URL",
    "WORKER_DATABASE_URL",
  ] as const) {
    const value = parsed[key];
    if (value !== undefined && !isPostgresUrl(value)) {
      // Name the variable only: the URL carries a password.
      throw new Error(
        `Invalid worker environment: ${key} is not a valid postgres:// URL; URL-encode special characters in the user name and password (e.g. \`/\` as %2F, \`+\` as %2B, \`@\` as %40)`,
      );
    }
  }

  if (isProd) {
    const problems: string[] = [];
    if (!parsed.DATABASE_MIGRATION_URL && !parsed.DATABASE_URL) {
      problems.push("DATABASE_URL (or DATABASE_MIGRATION_URL) is required");
    }
    if (!parsed.WORKER_DATABASE_URL) {
      problems.push(
        "WORKER_DATABASE_URL is required: job handlers connect as librehr_worker, never as the owner (see docs/guides/upgrading.md)",
      );
    } else if (
      connectsAsNonRuntimeUser(parsed.WORKER_DATABASE_URL, {
        privilegedUrls: [parsed.DATABASE_MIGRATION_URL, parsed.DATABASE_URL],
        postgresUser: parsed.POSTGRES_USER,
      })
    ) {
      // Never echo the user name: name the variable and the expected role.
      problems.push(
        "WORKER_DATABASE_URL connects as the owner/migration, pg-boss or bootstrap role; job handlers must connect as librehr_worker so row-level security and the append-only rules apply",
      );
    }
    for (const key of [
      "DATABASE_MIGRATION_URL",
      "DATABASE_URL",
      "WORKER_DATABASE_URL",
      "SMTP_USER",
      "SMTP_PASS",
    ] as const) {
      if (parsed[key]?.includes("dev_password")) {
        problems.push(`${key} contains a development password (dev_password)`);
      }
    }
    if (!timeChainKey || timeChainKey === DEV_DEFAULTS.TIME_CHAIN_KEY) {
      problems.push(
        "TIME_CHAIN_KEY (or TIME_CHAIN_KEY_FILE) is required and must not be the development default",
      );
    } else if (timeChainKey.length < 32) {
      problems.push("TIME_CHAIN_KEY must be at least 32 characters");
    }
    problems.push(...webhooks.problems);
    if (problems.length > 0) {
      throw new Error(`Invalid worker environment: ${problems.join("; ")}`);
    }
  }

  // Malformed keys stop any environment; production adds its own above.
  if (!isProd && webhooks.problems.length > 0) {
    throw new Error(
      `Invalid worker environment: ${webhooks.problems.join("; ")}`,
    );
  }

  const queueDatabaseUrl =
    parsed.DATABASE_MIGRATION_URL ??
    parsed.DATABASE_URL ??
    DEV_DEFAULTS.DATABASE_URL;
  // Outside production a missing handler URL keeps the old single-URL layout
  // (decision D2); production refused it above.
  const runtimeDatabaseUrl = parsed.WORKER_DATABASE_URL ?? queueDatabaseUrl;
  const smtpHost =
    parsed.SMTP_HOST ?? (isProd ? undefined : DEV_DEFAULTS.SMTP_HOST);

  return {
    NODE_ENV: parsed.NODE_ENV,
    QUEUE_DATABASE_URL: queueDatabaseUrl,
    RUNTIME_DATABASE_URL: runtimeDatabaseUrl,
    LOG_LEVEL: parsed.LOG_LEVEL,
    NOTICE_EMAIL_TTL_HOURS: parsed.NOTICE_EMAIL_TTL_HOURS,
    TIME_CHAIN_KEY: timeChainKey ?? DEV_DEFAULTS.TIME_CHAIN_KEY,
    SMTP: smtpHost
      ? {
          host: smtpHost,
          port: parsed.SMTP_PORT,
          from: parsed.SMTP_FROM,
          ...(parsed.SMTP_USER ? { user: parsed.SMTP_USER } : {}),
          ...(parsed.SMTP_PASS ? { pass: parsed.SMTP_PASS } : {}),
        }
      : null,
    SCHEDULER: {
      enabled: parsed.SCHEDULER_ENABLED,
      tickCron: parsed.SCHEDULER_TICK_CRON,
      graceMinutes: parsed.SCHEDULER_GRACE_MINUTES,
      jobs: parsed.SCHEDULER_JOBS ?? DEFAULT_SCHEDULER_JOBS,
    },
    TIME_EXPORT: {
      fileTtlHours: parsed.TIME_EXPORT_FILE_TTL_HOURS,
      maxFileBytes: parsed.TIME_EXPORT_MAX_FILE_MB * 1024 * 1024,
    },
    HEARTBEAT_FILE: parsed.WORKER_HEARTBEAT_FILE ?? DEFAULT_HEARTBEAT_FILE,
    RETENTION_ENFORCEMENT_ENABLED: parsed.RETENTION_ENFORCEMENT_ENABLED,
    WEBHOOKS: webhooks.value,
  };
}
