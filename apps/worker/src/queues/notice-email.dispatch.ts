import { withTenant, type Sql } from "@librehr/db";
import { z } from "zod";
import { renderNoticeEmail } from "@librehr/core/notice-email";
import { parsePayload } from "../lib/payload.js";
import {
  NoticePayloadSchema,
  NoticeRecipientSchema,
} from "../lib/notice-payload.js";
import { smtpErrorFields } from "../lib/smtp-error.js";
import type { MailMessage, MailSender } from "./email.send.js";

export const NoticeEmailDispatchPayloadSchema = z.strictObject({});
export const noticeEmailDispatchSingletonKey = (): string =>
  "notice.email.dispatch";

/** Validate queue input before starting the outbox sweep. */
export async function handleNoticeEmailDispatch(
  job: { data: unknown },
  dispatch: () => Promise<void>,
): Promise<void> {
  parsePayload(
    "notice.email.dispatch",
    NoticeEmailDispatchPayloadSchema,
    job.data,
  );
  await dispatch();
}

/**
 * How long a claimed message is hidden from other sweeps. Well above the
 * SMTP timeouts (lib/smtp-mailer.ts), so a message is only claimed again when
 * the process that claimed it died before recording the result.
 */
const CLAIM_LEASE_SECONDS = 300;
const SWEEP_LIMIT = 50;
/**
 * A sweep stops claiming new messages after this long, well inside pg-boss's
 * 15-minute job expiry, so an expired job is never re-run while it still
 * sends. The next minute's sweep picks up the rest.
 */
const SWEEP_BUDGET_MS = 5 * 60 * 1000;

export interface NoticeDispatchLogger {
  info(obj: object): void;
  warn(obj: object): void;
  error(obj: object): void;
}

interface DueNotice {
  notice_id: string;
  organization_id: string;
}

interface ClaimedRow {
  recipient: string;
  payload: unknown;
  attempts: number;
  expired: boolean;
}

type Claim =
  | { kind: "gone" }
  | { kind: "expired"; attempts: number }
  | { kind: "dropped"; reason: "invalid_recipient" | "invalid_payload" }
  | { kind: "send"; attempt: number; message: MailMessage };

const silent: NoticeDispatchLogger = { info() {}, warn() {}, error() {} };

/**
 * Claims one due message in its organization's RLS context and commits
 * before any SMTP call: row lock with SKIP LOCKED, then a lease on
 * next_attempt_at. Expired messages and messages that can never be sent (bad
 * recipient, a payload this worker cannot render) are deleted here.
 */
async function claim(
  sql: Sql,
  item: DueNotice,
  ttlHours: number,
): Promise<Claim> {
  return withTenant(
    sql,
    { organizationId: item.organization_id },
    async (tx) => {
      const rows = await tx<ClaimedRow[]>`
      SELECT recipient, payload, attempts,
        created_at <= now() - make_interval(hours => ${ttlHours}) AS expired
      FROM notice_email_outbox
      WHERE id = ${item.notice_id} AND next_attempt_at <= now()
      FOR UPDATE SKIP LOCKED`;
      const row = rows[0];
      if (!row) return { kind: "gone" };
      const drop = async () =>
        tx`DELETE FROM notice_email_outbox WHERE id = ${item.notice_id}`;
      if (row.expired) {
        await drop();
        return { kind: "expired", attempts: row.attempts };
      }
      const to = NoticeRecipientSchema.safeParse(row.recipient);
      if (!to.success) {
        await drop();
        return { kind: "dropped", reason: "invalid_recipient" };
      }
      const payload = NoticePayloadSchema.safeParse(row.payload);
      if (!payload.success) {
        await drop();
        return { kind: "dropped", reason: "invalid_payload" };
      }
      await tx`UPDATE notice_email_outbox SET attempts = attempts + 1,
        next_attempt_at = now() + make_interval(secs => ${CLAIM_LEASE_SECONDS})
      WHERE id = ${item.notice_id}`;
      return {
        kind: "send",
        attempt: row.attempts + 1,
        message: { to: to.data, ...renderNoticeEmail(payload.data) },
      };
    },
  );
}

/**
 * Records a failed try: the next attempt waits 1, 2, 4 ... 60 minutes.
 * Guarded by the attempt number, so a result that arrives after another
 * sweep re-claimed the row (lease expired) changes nothing.
 */
async function recordFailure(
  sql: Sql,
  item: DueNotice,
  attempt: number,
): Promise<void> {
  await withTenant(
    sql,
    { organizationId: item.organization_id },
    (tx) =>
      tx`UPDATE notice_email_outbox
      SET next_attempt_at = now() + make_interval(secs =>
        LEAST(3600, 60 * power(2, LEAST(${attempt} - 1, 6)))::integer)
      WHERE id = ${item.notice_id} AND attempts = ${attempt}`,
  );
}

async function recordSent(sql: Sql, item: DueNotice): Promise<void> {
  await withTenant(
    sql,
    { organizationId: item.organization_id },
    (tx) => tx`DELETE FROM notice_email_outbox WHERE id = ${item.notice_id}`,
  );
}

/**
 * Drains committed notice mail (NOT-001): claim, commit, send with no
 * transaction open, then record. The lease keeps simultaneous sweeps from
 * sending the same message; a crash after SMTP accepts it can still resend
 * it (at-least-once). Sent content is deleted immediately; failed messages
 * retry with a capped delay until they expire after `ttlHours`.
 *
 * Logs carry ids, counts, error classes and SMTP codes only: never the
 * recipient, names or the SMTP server's message text, which often quotes
 * the address.
 */
export async function dispatchNoticeEmails(
  sql: Sql,
  mailer: MailSender | null,
  ttlHours = 72,
  logger: NoticeDispatchLogger = silent,
  now: () => number = Date.now,
): Promise<void> {
  const deadline = now() + SWEEP_BUDGET_MS;
  const due = await sql<
    DueNotice[]
  >`SELECT * FROM public.librehr_due_notice_emails(${SWEEP_LIMIT})`;
  const counts = { sent: 0, failed: 0, dropped: 0, expired: 0 };
  for (const item of due) {
    if (now() > deadline) break;
    const ids = {
      requirement: "NOT-001",
      organizationId: item.organization_id,
      noticeId: item.notice_id,
    };
    const claimed = await claim(sql, item, ttlHours);
    if (claimed.kind === "gone") continue;
    if (claimed.kind === "expired") {
      counts.expired++;
      logger.warn({
        msg: "notice email expired without delivery",
        ...ids,
        attempts: claimed.attempts,
      });
      continue;
    }
    if (claimed.kind === "dropped") {
      counts.dropped++;
      logger.error({
        msg: "notice email dropped: it can never be delivered",
        ...ids,
        reason: claimed.reason,
      });
      continue;
    }
    try {
      if (!mailer) {
        counts.failed++;
        logger.warn({
          msg: "notice email delivery failed",
          ...ids,
          attempt: claimed.attempt,
          reason: "smtp_not_configured",
        });
        await recordFailure(sql, item, claimed.attempt);
        continue;
      }
      await mailer.sendMail(claimed.message);
    } catch (err) {
      counts.failed++;
      logger.warn({
        msg: "notice email delivery failed",
        ...ids,
        attempt: claimed.attempt,
        reason: "smtp_error",
        ...smtpErrorFields(err),
      });
      await recordFailure(sql, item, claimed.attempt);
      continue;
    }
    counts.sent++;
    await recordSent(sql, item);
  }
  if (counts.sent + counts.failed + counts.dropped + counts.expired > 0) {
    logger.info({
      msg: "notice email sweep finished",
      requirement: "NOT-001",
      ...counts,
    });
  }
}
