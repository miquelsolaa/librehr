// The "my leave requests" list of the time off page, with the cancel action.
import { useTranslations } from "next-intl";
import { Button, StatusPill, type StatusPillType } from "@librehr/ui";
import type { LeaveRequest } from "@librehr/contracts";

function pillStatus(status: string): StatusPillType {
  if (status === "approved" || status === "rejected" || status === "pending")
    return status;
  return "draft";
}

export function RequestsSection({
  requests,
  cancelError,
  cancellingId,
  today,
  dateRange,
  onCancel,
}: {
  requests: LeaveRequest[];
  cancelError: "failed" | "started" | null;
  cancellingId: string | null;
  /** The viewer's local date, to tell which approved leave has begun. */
  today: string;
  dateRange: (start: string, end: string) => string;
  onCancel: (request: LeaveRequest) => void;
}) {
  const t = useTranslations("timeOff");

  const statusLabel = (status: string) => {
    switch (status) {
      case "pending":
        return t("statusPending");
      case "approved":
        return t("statusApproved");
      case "rejected":
        return t("statusRejected");
      case "cancelled":
        return t("statusCancelled");
      default:
        return t("statusDraft");
    }
  };

  // LEA-004: the API refuses the requester once the leave has started (the
  // business date of their location decides; this is the viewer's day).
  const isOpen = (request: LeaveRequest) =>
    request.status === "pending" || request.status === "approved";
  // A pending request was never booked, so it can always be withdrawn.
  const hasStarted = (request: LeaveRequest) =>
    request.status === "approved" && request.startDate <= today;

  return (
    <section
      aria-labelledby="leave-requests"
      className="overflow-hidden rounded-card border border-border bg-surface"
    >
      <div className="border-b border-border px-5 py-4 sm:px-6">
        <h2
          id="leave-requests"
          className="text-base font-semibold text-foreground"
        >
          {t("requestsTitle")}
        </h2>
      </div>
      {cancelError && (
        <p role="alert" className="px-6 pt-4 text-sm text-danger">
          {cancelError === "started" ? t("cancelStarted") : t("cancelError")}
        </p>
      )}
      {requests.length === 0 ? (
        <p className="px-6 py-10 text-sm text-muted-foreground">
          {t("noRequests")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {requests.map((request) => (
            <li
              key={request.id}
              className="flex flex-col gap-4 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6"
            >
              <div className="min-w-0 space-y-1">
                <p className="font-medium text-foreground">
                  {request.leaveTypeName ?? t("leaveType")}
                </p>
                <p className="text-sm text-muted-foreground tabular-nums">
                  {dateRange(request.startDate, request.endDate)}{" "}
                  <span aria-hidden="true">·</span> {request.workingDays}{" "}
                  {t("days")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <StatusPill
                  status={pillStatus(request.status)}
                  label={statusLabel(request.status)}
                />
                {hasStarted(request) && (
                  <p className="text-sm text-muted-foreground">
                    {t("cancelStarted")}
                  </p>
                )}
                {isOpen(request) && !hasStarted(request) && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-11"
                    disabled={cancellingId !== null}
                    onClick={() => onCancel(request)}
                  >
                    {cancellingId === request.id
                      ? t("cancelling")
                      : t("cancel")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
