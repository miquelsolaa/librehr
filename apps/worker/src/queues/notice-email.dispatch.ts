import { withTenant, type Sql } from "@librehr/db";
import { z } from "zod";
import { renderNoticeEmail } from "@librehr/core/notice-email";
import { parsePayload } from "../lib/payload.js";
import type { MailSender } from "./email.send.js";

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

interface DueNotice {
  notice_id: string;
  organization_id: string;
}
const base = { appUrl: z.string().url(), locale: z.enum(["ca", "es", "en"]) };
const payloadSchema = z.discriminatedUnion("template", [
  z.object({
    ...base,
    template: z.literal("correction"),
    employeeName: z.string(),
    date: z.string(),
  }),
  z.object({ ...base, template: z.literal("document") }),
  z.object({
    ...base,
    template: z.literal("leave-requested"),
    employeeName: z.string(),
    range: z.string(),
  }),
  z.object({
    ...base,
    template: z.literal("leave-decided"),
    decision: z.enum(["approve", "reject"]),
    range: z.string(),
  }),
]);
interface NoticeMessage {
  recipient: string;
  payload: unknown;
  expired: boolean;
}

/**
 * Drain committed notice mail. The row lock prevents simultaneous sweeps from
 * sending the same message; a crash after SMTP accepts it can still resend it.
 * Sent content is deleted immediately; failed messages retry with a capped delay.
 */
export async function dispatchNoticeEmails(
  sql: Sql,
  mailer: MailSender | null,
  ttlHours = 72,
  logger: { warn(obj: object): void } = { warn() {} },
): Promise<void> {
  const due = await sql<
    DueNotice[]
  >`SELECT * FROM public.librehr_due_notice_emails(50)`;
  for (const item of due) {
    await withTenant(
      sql,
      { organizationId: item.organization_id },
      async (tx) => {
        const rows = await tx<NoticeMessage[]>`
        SELECT recipient, payload,
          created_at <= now() - make_interval(hours => ${ttlHours}) AS expired FROM notice_email_outbox
        WHERE id = ${item.notice_id} AND next_attempt_at <= now()
        FOR UPDATE SKIP LOCKED`;
        const row = rows[0];
        if (!row) return;
        if (row.expired) {
          await tx`DELETE FROM notice_email_outbox WHERE id = ${item.notice_id}`;
          logger.warn({
            msg: "notice email expired without delivery",
            requirement: "NOT-001",
          });
          return;
        }
        try {
          if (!mailer) throw new Error("SMTP unavailable");
          await mailer.sendMail({
            to: z.string().email().parse(row.recipient),
            ...renderNoticeEmail(payloadSchema.parse(row.payload)),
          });
          await tx`DELETE FROM notice_email_outbox WHERE id = ${item.notice_id}`;
        } catch {
          await tx`UPDATE notice_email_outbox SET attempts = attempts + 1,
          next_attempt_at = now() + make_interval(secs => LEAST(3600, 60 * power(2, LEAST(attempts, 6)))::integer)
          WHERE id = ${item.notice_id}`;
        }
      },
    );
  }
}
