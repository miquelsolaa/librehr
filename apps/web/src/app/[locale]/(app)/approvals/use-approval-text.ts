// Translated labels for approval rows and the decision dialog, kept out of the
// page so it only holds state and wiring.
import { useTranslations } from "next-intl";
import type { PendingLeaveApproval } from "@librehr/contracts";
import { formatCalendarDate, formatDateTime } from "@/lib/format";
import type { Item } from "./approvals-items";

export function useApprovalText(locale: string) {
  const t = useTranslations("approvals");
  const tTime = useTranslations("timeTracking");
  const tOff = useTranslations("timeOff");

  const eventLabel = (type: string) =>
    ({
      clock_in: tTime("clockIn"),
      clock_out: tTime("clockOut"),
      break_start: tTime("startBreak"),
      break_end: tTime("endBreak"),
    })[type] ?? type;

  const leaveDates = (r: PendingLeaveApproval) => {
    const start = formatCalendarDate(r.startDate, locale);
    const dates =
      r.endDate === r.startDate
        ? start
        : t("dateRange", { start, end: formatCalendarDate(r.endDate, locale) });
    const halves = [
      r.halfDayStart ? tOff("halfDayStart") : null,
      r.halfDayEnd ? tOff("halfDayEnd") : null,
    ].filter((h): h is string => h !== null);
    if (halves.length === 0) return dates;
    const halfDays = new Intl.ListFormat(locale, {
      type: "conjunction",
    }).format(halves);
    return t("datesWithHalfDays", { dates, halfDays });
  };

  const subject = ({ kind, item }: Item) =>
    kind === "leave"
      ? t("subjectLeave", {
          name: item.employeeName ?? "",
          type: item.leaveTypeName ?? "",
          dates: leaveDates(item),
        })
      : t("subjectCorrection", {
          name: item.employeeName ?? "",
          event: eventLabel(item.proposedEventType),
          when: formatDateTime(item.proposedOccurredAt, locale),
        });

  return { eventLabel, leaveDates, subject };
}
