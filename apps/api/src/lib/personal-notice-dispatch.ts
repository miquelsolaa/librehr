import {
  EmployeeRepository,
  NotificationRepository,
  OrganizationRepository,
  type TenantTx,
} from "@librehr/db";
import { queueNoticeEmails } from "./notice-outbox.js";
import {
  correctionNoticeRecipients,
  emailOfUser,
  userIdOfEmployee,
} from "../policies/notice-recipients.js";
import {
  correctionNotice,
  documentNotice,
  localDate,
  noticeLocale,
} from "./personal-notices.js";

/** Typed notice data and its recipient, persisted for worker delivery. */
export type OutboundNotice =
  import("@librehr/core/notice-email").NoticeEmailData & { to: string };

const employeeRepo = new EmployeeRepository();
const notificationRepo = new NotificationRepository();
const orgRepo = new OrganizationRepository();

/**
 * NOT-001 (a): notifies everyone `/v1/approvals/pending` lists a new time
 * correction to, in the app and by email. Call only when the correction was
 * created by this request, so a replay notifies nobody again.
 *
 * Email is queued in the same transaction for worker delivery. Without an
 * `appUrl` (no absolute links) only the in-app notices are written.
 */
export async function notifyCorrectionApprovers(
  tx: TenantTx,
  input: {
    employeeId: string;
    employeeName: string;
    occurredAt: Date;
    appUrl: string | undefined;
  },
): Promise<void> {
  const target = (await employeeRepo.findScopeByIds(tx, [input.employeeId]))[0];
  if (!target) return;
  const org = await orgRepo.findById(tx, target.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const date = localDate(input.occurredAt, org?.timezone);
  const notice = correctionNotice(locale, input.employeeName, date);
  const outbound: OutboundNotice[] = [];
  const recipients = await correctionNoticeRecipients(tx, target);
  await notificationRepo.createForUsers(
    tx,
    recipients.map((r) => r.userId),
    {
      title: notice.title,
      body: notice.body,
      category: "time_correction",
      link: "/approvals",
    },
  );
  for (const { email: to } of recipients) {
    if (to && input.appUrl) {
      outbound.push({
        template: "correction",
        appUrl: input.appUrl,
        locale,
        employeeName: input.employeeName,
        date,
        to,
      });
    }
  }
  await queueNoticeEmails(tx, outbound);
}

/**
 * NOT-001 (b): tells the employee an individual document was uploaded for
 * them. The title and category are never part of the notice or the email.
 * Company, department and location documents notify nobody (not done).
 */
export async function notifyDocumentEmployee(
  tx: TenantTx,
  input: {
    organizationId: string;
    employeeId: string;
    appUrl: string | undefined;
  },
): Promise<void> {
  const userId = await userIdOfEmployee(tx, input.employeeId);
  if (!userId) return;
  const org = await orgRepo.findById(tx, input.organizationId);
  const locale = noticeLocale(org?.defaultLocale);
  const notice = documentNotice(locale);
  await notificationRepo.create(tx, {
    userId,
    title: notice.title,
    body: notice.body,
    category: "document",
    link: "/documents",
  });
  const to = await emailOfUser(tx, userId);
  if (!to || !input.appUrl) return;
  await queueNoticeEmails(tx, [
    { template: "document", appUrl: input.appUrl, locale, to },
  ]);
}
