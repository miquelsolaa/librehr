import { PgBoss } from "pg-boss";
import pino from "pino";
import { loadWorkerEnv } from "./env.js";
import { handleEmailSend } from "./queues/email.send.js";
import {
  dispatchNoticeEmails,
  handleNoticeEmailDispatch,
} from "./queues/notice-email.dispatch.js";
import {
  dispatchWebhookDeliveries,
  handleWebhookDispatch,
} from "./queues/webhook.dispatch.js";
import { handleLeaveAccrue } from "./queues/leave.accrue.js";
import { handleTimeCloseDay } from "./queues/time.close-day.js";
import { handleRetentionEnforce } from "./queues/retention.enforce.js";
import { handleRetentionSweepGlobal } from "./queues/retention.sweep-global.js";
import { handleAuditVerifyChain } from "./queues/audit.verify-chain.js";
import { handleSchedulerTick } from "./queues/scheduler.tick.js";
import { handleTimeExport } from "./queues/time.export.js";
import { handleTimeExportCleanup } from "./queues/time.export-cleanup.js";
import {
  configureTimeExportSchedules,
  handleTimeExportDispatch,
} from "./queues/time.export-dispatch.js";
import { createSmtpMailer } from "./lib/smtp-mailer.js";
import { processBatch, type BatchJob } from "./lib/process-batch.js";
import { configureEnvelopeKeys, createDatabaseClient } from "@librehr/db";
import { sendPinnedRequest } from "@librehr/db/outbound/request";
import { assertRuntimeRole } from "@librehr/db/db-roles";
import { SystemClock } from "@librehr/core";
import { enqueue, type QueueName } from "./lib/enqueue.js";
import { ensureQueues } from "./lib/queue-setup.js";
import { QUEUE_WORK_OPTIONS } from "./lib/work-options.js";
import { configureSchedule, dispatchDueJobs } from "./lib/scheduler.js";
import {
  clearHeartbeatFile,
  createHeartbeat,
  touchHeartbeatFile,
  trackQueueRunning,
} from "./lib/heartbeat.js";

const env = loadWorkerEnv();

const logger = pino({
  level: env.LOG_LEVEL,
  timestamp: pino.stdTimeFunctions.isoTime,
});

export async function startWorker(): Promise<void> {
  logger.info({ msg: "Bootstrapping LibreHR Background Worker (pg-boss)..." });
  // Healthy only once this process has registered every queue.
  await clearHeartbeatFile(env.HEARTBEAT_FILE);

  const mailer = env.SMTP ? createSmtpMailer(env.SMTP) : null;
  if (env.SMTP?.tls === "none" && env.NODE_ENV === "production") {
    logger.warn({
      msg: "SMTP_TLS=none: mail and SMTP credentials can travel unencrypted; use it only for a relay on this host or a private network",
    });
  }
  if (!mailer) {
    logger.warn({
      msg: "SMTP_HOST is not set: email.send jobs will fail and be retried until SMTP is configured",
    });
  }

  // Webhook signing secrets are envelope-sealed (ADM-006).
  if (env.WEBHOOKS.envelope) {
    configureEnvelopeKeys(env.WEBHOOKS.envelope);
  } else if (env.NODE_ENV === "production") {
    logger.warn({
      msg: "ENVELOPE_MASTER_KEY is not set for the worker: webhook deliveries cannot be signed and will fail until it is set to the API's key",
    });
  }

  // Handlers run as librehr_worker (NOBYPASSRLS, no UPDATE/DELETE on the
  // append-only tables). Tenant access goes through withTenant and RLS.
  const sql = createDatabaseClient(env.RUNTIME_DATABASE_URL);
  // Before any queue is registered: the name check in loadWorkerEnv cannot
  // see a superuser with another name, and such a role ignores RLS.
  try {
    await assertRuntimeRole(sql, {
      variable: "WORKER_DATABASE_URL",
      expectedRole: "librehr_worker",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (env.NODE_ENV === "production") throw err;
    logger.warn({ msg: `${message} Production refuses to start like this.` });
  }

  // pg-boss alone uses the owner URL: it creates and migrates its schema.
  const boss = new PgBoss({
    connectionString: env.QUEUE_DATABASE_URL,
    schema: "pgboss",
  });

  boss.on("error", (err: unknown) => {
    logger.error({
      msg: "pg-boss internal error",
      err: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
  });

  await boss.start();
  const isQueueRunning = trackQueueRunning(boss);
  logger.info({ msg: "pg-boss started successfully" });

  // Creates missing queues and warns about existing ones whose policy pg-boss cannot change.
  await ensureQueues(boss, logger);

  // perJobResults: every job in a batch is settled on its own, so one bad job cannot fail or
  // block the rest of the batch. Batch size and concurrency are explicit per queue
  // (lib/work-options.ts); pg-boss would otherwise default both to 1.
  const register = (
    queue: QueueName,
    handler: (job: BatchJob<unknown>) => Promise<unknown>,
  ) =>
    boss.work<unknown>(
      queue,
      { perJobResults: true, ...QUEUE_WORK_OPTIONS[queue] },
      (jobs) => processBatch(queue, jobs, handler, logger),
    );

  await register("email.send", (job) => handleEmailSend(job, mailer));
  await register("leave.accrue", (job) =>
    handleLeaveAccrue(job, { sql, logger }),
  );
  await register("retention.enforce", (job) =>
    handleRetentionEnforce(job, {
      sql,
      logger,
      enforcementEnabled: env.RETENTION_ENFORCEMENT_ENABLED,
    }),
  );
  await register("retention.sweep-global", (job) =>
    handleRetentionSweepGlobal(job, { sql, logger }),
  );
  await register("audit.verify-chain", (job) =>
    handleAuditVerifyChain(job, {
      sql,
      timeChainKey: env.TIME_CHAIN_KEY,
      logger,
    }),
  );
  await register("time.close-day", (job) =>
    handleTimeCloseDay(job, { sql, logger }),
  );
  const clock = new SystemClock();
  await register("scheduler.tick", (job) =>
    handleSchedulerTick(job, (jobId) =>
      dispatchDueJobs(
        { sql, boss, logger, config: env.SCHEDULER, clock },
        jobId,
      ),
    ),
  );

  // Background time exports (TIM-006): outbox sweep, build, file cleanup.
  await register("time.export", (job) =>
    handleTimeExport(job, {
      sql,
      timeChainKey: env.TIME_CHAIN_KEY,
      clock,
      fileTtlHours: env.TIME_EXPORT.fileTtlHours,
      maxFileBytes: env.TIME_EXPORT.maxFileBytes,
      logger,
    }),
  );
  await register("notice.email.dispatch", (job) =>
    handleNoticeEmailDispatch(job, () =>
      dispatchNoticeEmails(sql, mailer, env.NOTICE_EMAIL_TTL_HOURS, logger),
    ),
  );
  await boss.schedule(
    "notice.email.dispatch",
    "* * * * *",
    {},
    { tz: "UTC", singletonKey: "notice.email.dispatch", missed: "once" },
  );
  await register("webhook.dispatch", (job) =>
    handleWebhookDispatch(job, () =>
      dispatchWebhookDeliveries({
        sql,
        send: sendPinnedRequest,
        urlPolicy: { allowPrivate: env.WEBHOOKS.allowPrivate },
        retentionDays: env.WEBHOOKS.retentionDays,
        logger,
      }),
    ),
  );
  await boss.schedule(
    "webhook.dispatch",
    "* * * * *",
    {},
    { tz: "UTC", singletonKey: "webhook.dispatch", missed: "once" },
  );
  await register("time.export.dispatch", (job) =>
    handleTimeExportDispatch(job, {
      sql,
      send: (payload) => enqueue(boss, "time.export", payload),
      logger,
    }),
  );
  await register("time.export.cleanup", (job) =>
    handleTimeExportCleanup(job, { sql, clock, logger }),
  );
  await configureTimeExportSchedules(boss);

  // The schedule is stored in pg-boss, so every worker instance installs the
  // same one and pg-boss sends a single tick per occurrence.
  await configureSchedule(boss, env.SCHEDULER, logger);

  // Liveness for the container healthcheck: started last, so the worker only
  // reports healthy once every queue is registered.
  const heartbeat = createHeartbeat({
    ping: () => sql`SELECT 1`,
    isQueueRunning,
    touch: touchHeartbeatFile(env.HEARTBEAT_FILE),
    logger,
  });
  heartbeat.start();

  const shutdown = async (signal: string) => {
    logger.info({ msg: `Received ${signal}, gracefully stopping worker...` });
    heartbeat.stop();
    await boss.stop({ graceful: true, timeout: 5000 });
    await sql.end({ timeout: 5 });
    logger.info({ msg: "Worker stopped cleanly" });
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

/**
 * Starts the worker and exits the process if start-up fails. Called by
 * src/main.ts; importing this module starts nothing.
 */
export function runWorker(): void {
  startWorker().catch((err: unknown) => {
    logger.error({
      msg: "Fatal worker start error",
      err: err instanceof Error ? err.message : String(err),
    });
    process.exit(1);
  });
}
