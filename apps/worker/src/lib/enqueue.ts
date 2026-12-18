import {
  NoticeEmailDispatchPayloadSchema,
  noticeEmailDispatchSingletonKey,
} from "../queues/notice-email.dispatch.js";
import {
  WebhookDispatchPayloadSchema,
  webhookDispatchSingletonKey,
} from "../queues/webhook.dispatch.js";
import type { SendOptions } from "pg-boss";
import {
  EmailJobPayloadSchema,
  emailSingletonKey,
} from "../queues/email.send.js";
import {
  LeaveAccruePayloadSchema,
  leaveAccrueSingletonKey,
} from "../queues/leave.accrue.js";
import {
  TimeCloseDayPayloadSchema,
  timeCloseDaySingletonKey,
} from "../queues/time.close-day.js";
import {
  RetentionEnforcePayloadSchema,
  retentionEnforceSingletonKey,
} from "../queues/retention.enforce.js";
import {
  RetentionSweepGlobalPayloadSchema,
  retentionSweepGlobalSingletonKey,
} from "../queues/retention.sweep-global.js";
import {
  AuditVerifyChainPayloadSchema,
  auditVerifyChainSingletonKey,
} from "../queues/audit.verify-chain.js";
import {
  SchedulerTickPayloadSchema,
  schedulerTickSingletonKey,
} from "../queues/scheduler.tick.js";
import {
  TIME_EXPORT_EXPIRE_SECONDS,
  TimeExportPayloadSchema,
  timeExportSingletonKey,
} from "../queues/time.export.js";
import {
  TimeExportDispatchPayloadSchema,
  timeExportDispatchSingletonKey,
} from "../queues/time.export-dispatch.js";
import {
  TimeExportCleanupPayloadSchema,
  timeExportCleanupSingletonKey,
} from "../queues/time.export-cleanup.js";
import { parsePayload } from "./payload.js";

export { AuditVerifyChainPayloadSchema };

/**
 * Every queue, its payload schema and its dedup key.
 *
 * Idempotency guarantee: queues are created with the `exclusive` policy, under which pg-boss
 * allows at most one job per `singletonKey` that is queued or active. That is enforced by a
 * unique index in Postgres, so it survives restarts and holds across worker processes (the old
 * in-memory Set did neither). It does not dedupe a job enqueued again after the first one has
 * completed; handlers must stay safe to re-run (at-least-once delivery).
 */
export const QUEUES = {
  "email.send": { schema: EmailJobPayloadSchema, key: emailSingletonKey },
  "notice.email.dispatch": {
    schema: NoticeEmailDispatchPayloadSchema,
    key: noticeEmailDispatchSingletonKey,
  },
  "webhook.dispatch": {
    schema: WebhookDispatchPayloadSchema,
    key: webhookDispatchSingletonKey,
  },
  "leave.accrue": {
    schema: LeaveAccruePayloadSchema,
    key: leaveAccrueSingletonKey,
  },
  "time.close-day": {
    schema: TimeCloseDayPayloadSchema,
    key: timeCloseDaySingletonKey,
  },
  "retention.enforce": {
    schema: RetentionEnforcePayloadSchema,
    key: retentionEnforceSingletonKey,
  },
  "retention.sweep-global": {
    schema: RetentionSweepGlobalPayloadSchema,
    key: retentionSweepGlobalSingletonKey,
  },
  "audit.verify-chain": {
    schema: AuditVerifyChainPayloadSchema,
    key: auditVerifyChainSingletonKey,
  },
  "scheduler.tick": {
    schema: SchedulerTickPayloadSchema,
    key: schedulerTickSingletonKey,
  },
  "time.export": {
    schema: TimeExportPayloadSchema,
    key: timeExportSingletonKey,
    // A long build must not be re-driven while it still runs (TIM-006).
    send: { expireInSeconds: TIME_EXPORT_EXPIRE_SECONDS },
  },
  "time.export.dispatch": {
    schema: TimeExportDispatchPayloadSchema,
    key: timeExportDispatchSingletonKey,
  },
  "time.export.cleanup": {
    schema: TimeExportCleanupPayloadSchema,
    key: timeExportCleanupSingletonKey,
  },
} as const;

export type QueueName = keyof typeof QUEUES;
export const QUEUE_POLICY = "exclusive";

export interface JobSender {
  send(
    name: string,
    data: object,
    options: SendOptions,
  ): Promise<string | null>;
}

/**
 * Validates a payload and enqueues it with its deterministic `singletonKey`. Returns null when
 * pg-boss rejected the job as a duplicate. Any producer (worker schedules, API) should use this
 * instead of calling `boss.send` directly.
 */
export async function enqueue<Q extends QueueName>(
  boss: JobSender,
  queue: Q,
  payload: unknown,
): Promise<string | null> {
  const { data, singletonKey, options } = prepareJob(queue, payload);
  return boss.send(queue, data, { ...options, singletonKey });
}

/**
 * Validates a payload and derives its `singletonKey` and the queue's extra send options
 * (e.g. a longer expiry), as {@link enqueue} sends it.
 */
export function prepareJob<Q extends QueueName>(
  queue: Q,
  payload: unknown,
): { data: object; singletonKey: string; options: SendOptions } {
  const { schema, key } = QUEUES[queue];
  // Only some queues set extra send options.
  const extra = (QUEUES[queue] as { send?: SendOptions }).send;
  const data = parsePayload(queue, schema, payload);
  // The union of per-queue key functions is not callable with a union argument; the pairing
  // is guaranteed by QUEUES itself.
  const singletonKey = (key as (p: typeof data) => string)(data);
  return { data, singletonKey, options: extra ?? {} };
}
