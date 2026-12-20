import { renderNoticeEmail } from "@librehr/core/notice-email";
import { withTenant, type Sql } from "@librehr/db";
import type { MailMessage } from "../../src/ports/mail.js";

/** Test-only inspection of committed messages; production delivery is in the worker. */
export async function collectNoticeEmails(
  sql: Sql,
  organizationId: string,
  sent: MailMessage[],
): Promise<void> {
  await withTenant(sql, { organizationId }, async (tx) => {
    const rows = await tx<
      {
        recipient: string;
        payload: import("@librehr/core/notice-email").NoticeEmailData;
      }[]
    >`
      DELETE FROM notice_email_outbox RETURNING recipient, payload`;
    sent.push(
      ...rows.map((row) => ({
        to: row.recipient,
        ...renderNoticeEmail(row.payload),
      })),
    );
  });
}
