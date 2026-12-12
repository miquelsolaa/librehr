// The two approval lists (leave and time corrections) shown by the page.
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import {
  PENDING_APPROVALS_LIMIT,
  type PendingApprovals,
  type PendingLeaveApproval,
} from "@librehr/contracts";
import { formatDateTime } from "@/lib/format";
import { ApprovalRow, ApprovalsSection } from "@/components/approvals-list";
import type { Item } from "./approvals-items";

export function ApprovalsSections({
  data,
  locale,
  actions,
  leaveDates,
  eventLabel,
}: {
  data: PendingApprovals;
  locale: string;
  actions: (entry: Item) => ReactNode;
  leaveDates: (r: PendingLeaveApproval) => string;
  eventLabel: (type: string) => string;
}) {
  const t = useTranslations("approvals");
  return (
    <>
      {data.truncated && (
        <p className="text-sm text-muted-foreground">
          {t("truncated", { limit: PENDING_APPROVALS_LIMIT })}
        </p>
      )}
      <ApprovalsSection
        title={t("leaveSection")}
        count={data.leaveRequests.length}
      >
        {data.leaveRequests.map((r) => (
          <ApprovalRow
            key={r.id}
            title={r.employeeName ?? ""}
            actions={actions({ kind: "leave", item: r })}
          >
            <p className="flex items-start gap-2">
              <span
                aria-hidden="true"
                className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: r.leaveTypeColor }}
              />
              {t("leaveDetails", {
                type: r.leaveTypeName ?? "",
                dates: leaveDates(r),
                days: r.workingDays,
              })}
            </p>
            {r.notes && <p className="text-muted-foreground">{r.notes}</p>}
            {r.selfApproval && (
              <p className="text-muted-foreground">{t("selfApprovalNote")}</p>
            )}
          </ApprovalRow>
        ))}
      </ApprovalsSection>
      <ApprovalsSection
        title={t("correctionsSection")}
        count={data.timeCorrections.length}
      >
        {data.timeCorrections.map((r) => (
          <ApprovalRow
            key={r.id}
            title={r.employeeName ?? ""}
            actions={actions({ kind: "correction", item: r })}
          >
            <p>
              {t("correctionDetails", {
                event: eventLabel(r.proposedEventType),
                when: formatDateTime(r.proposedOccurredAt, locale),
              })}
            </p>
            <p className="text-muted-foreground">{r.reason}</p>
          </ApprovalRow>
        ))}
      </ApprovalsSection>
    </>
  );
}
