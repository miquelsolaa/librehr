import type { TenantTx } from "@librehr/db";
import type { OutboundNotice } from "./personal-notice-dispatch.js";

/**
 * Persists mail in the same transaction as the event; no SMTP call is made
 * here. One statement whatever the number of recipients (findings 23, 86).
 */
export async function queueNoticeEmails(
  tx: TenantTx,
  notices: readonly OutboundNotice[],
): Promise<void> {
  if (notices.length === 0) return;
  const recipients: string[] = [];
  const payloads: string[] = [];
  for (const notice of notices) {
    const { to, ...payload } = notice;
    recipients.push(to);
    payloads.push(JSON.stringify(payload));
  }
  await tx`INSERT INTO notice_email_outbox (recipient, payload)
    SELECT r, p::jsonb
    FROM unnest(${recipients}::text[], ${payloads}::text[]) AS n(r, p)`;
}
