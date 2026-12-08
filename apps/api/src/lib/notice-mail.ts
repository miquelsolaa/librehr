import type { MailPort } from "../ports/mail.js";
import { logger } from "../middleware/logger.js";
import type { NoticeEmail } from "./personal-notices.js";
import type { OutboundNotice } from "./personal-notice-dispatch.js";

/**
 * Sends one notice email after the database write has committed. Delivery
 * failure never fails the request (as for invitations): only the error class
 * is logged, because SMTP messages often quote the recipient address.
 *
 * Not retried. A replayed request does not reach this point again, because the
 * caller sends only when its write created something new.
 */
export async function deliverNotice(
  mail: MailPort,
  to: string,
  message: NoticeEmail,
): Promise<void> {
  await mail.sendMail({ to, ...message }).catch((err: unknown) => {
    logger.error(
      { errName: err instanceof Error ? err.name : "unknown" },
      "notice email failed",
    );
  });
}

/** Sends the notices queued by a transaction; a no-op without SMTP. */
export async function deliverNotices(
  mail: MailPort | undefined,
  notices: readonly OutboundNotice[],
): Promise<void> {
  if (!mail) return;
  for (const notice of notices) {
    await deliverNotice(mail, notice.to, notice);
  }
}
