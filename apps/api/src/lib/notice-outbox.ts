import type { TenantTx } from "@librehr/db";
import type { OutboundNotice } from "./personal-notice-dispatch.js";

/** Persists mail in the same transaction as the event; no SMTP call is made here. */
export async function queueNoticeEmails(
  tx: TenantTx,
  notices: readonly OutboundNotice[],
): Promise<void> {
  for (const notice of notices) {
    const { to, ...payload } = notice;
    await tx`INSERT INTO notice_email_outbox (recipient, payload)
      VALUES (${to}, ${tx.json(payload)})`;
  }
}
