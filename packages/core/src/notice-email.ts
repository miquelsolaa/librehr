import {
  correctionEmail,
  documentEmail,
  type NoticeLocale,
} from "./personal-notices.js";
import {
  leaveDecidedEmail,
  leaveRequestedEmail,
  type LeaveDecision,
} from "./leave-notices.js";

export type NoticeEmailData =
  | {
      template: "correction";
      appUrl: string;
      locale: NoticeLocale;
      employeeName: string;
      date: string;
    }
  | { template: "document"; appUrl: string; locale: NoticeLocale }
  | {
      template: "leave-requested";
      appUrl: string;
      locale: NoticeLocale;
      employeeName: string;
      range: string;
    }
  | {
      template: "leave-decided";
      appUrl: string;
      locale: NoticeLocale;
      decision: LeaveDecision;
      range: string;
    };

export function renderNoticeEmail(data: NoticeEmailData) {
  switch (data.template) {
    case "correction":
      return correctionEmail(
        data.appUrl,
        data.locale,
        data.employeeName,
        data.date,
      );
    case "document":
      return documentEmail(data.appUrl, data.locale);
    case "leave-requested":
      return leaveRequestedEmail(
        data.appUrl,
        data.locale,
        data.employeeName,
        data.range,
      );
    case "leave-decided":
      return leaveDecidedEmail(
        data.appUrl,
        data.locale,
        data.decision,
        data.range,
      );
  }
}
