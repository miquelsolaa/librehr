"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Plus, Users, Inbox } from "lucide-react";
import { Button, PageHeader, ConfirmDialog } from "@librehr/ui";
import { formatCalendarDate, localIsoDate } from "@/lib/format";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { BalanceCards, BalanceHistory } from "./balance-sections";
import { PolicyPanels } from "./policy-panels";
import { RequestsSection } from "./requests-section";
import type {
  LeaveBalanceSummary,
  LeaveRequest,
  ApprovalDelegation,
  BlackoutPeriod,
} from "@librehr/contracts";

type PageData = {
  balance: LeaveBalanceSummary;
  requests: LeaveRequest[];
  blackouts: BlackoutPeriod[] | null;
  delegations: ApprovalDelegation[] | null;
};

export default function TimeOffPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";
  const t = useTranslations("timeOff");
  const tNav = useTranslations("nav");
  // Approvers decide their team's requests in the approvals inbox.
  const [canApprove, setCanApprove] = React.useState(false);
  React.useEffect(() => {
    const role = getStoredSession()?.role;
    setCanApprove(role === "manager" || role === "admin");
  }, []);
  const [data, setData] = React.useState<PageData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<"session" | "load" | null>(null);
  const [cancelError, setCancelError] = React.useState<
    "failed" | "started" | null
  >(null);
  const [cancellingId, setCancellingId] = React.useState<string | null>(null);

  const fetchData = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    const session = getStoredSession();
    if (!session) {
      setData(null);
      setError("session");
      setLoading(false);
      return;
    }
    try {
      const client = getApiClient();
      const [balance, requests, blackouts, delegations] = await Promise.all([
        client.getLeaveBalance(),
        // "My leave requests": the caller's own only, even for an admin or
        // a manager, whose scope would otherwise list other people's.
        client.listLeaveRequests({ mine: true }),
        client.listBlackoutPeriods().catch(() => null),
        client.listApprovalDelegations().catch(() => null),
      ]);
      setData({ balance, requests, blackouts, delegations });
    } catch {
      setData(null);
      setError("load");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const [confirmCancel, setConfirmCancel] = React.useState<LeaveRequest | null>(
    null,
  );
  const dateRange = (start: string, end: string) =>
    `${formatCalendarDate(start, locale)} – ${formatCalendarDate(end, locale)}`;

  // The viewer's day; the API decides by the location's business date.
  const today = localIsoDate();

  const handleCancel = async (id: string) => {
    const session = getStoredSession();
    if (!session) {
      setCancelError("failed");
      return;
    }
    setCancelError(null);
    setCancellingId(id);
    try {
      await getApiClient().cancelLeaveRequest(id);
      await fetchData();
    } catch (err: unknown) {
      // The location's business date decides, and it can be a day ahead of
      // the viewer's around midnight: say why instead of "try again".
      setCancelError(
        typeof err === "object" &&
          err !== null &&
          "code" in err &&
          err.code === "LEAVE_ALREADY_STARTED"
          ? "started"
          : "failed",
      );
    } finally {
      setCancellingId(null);
    }
  };

  // LEA-005: balances are per leave type; entries with no recorded type
  // (written before per-type balances) are shown as "unassigned".
  const typeLabel = (leaveTypeId: string | null | undefined) => {
    if (!leaveTypeId) return t("unassignedBalance");
    const type = data?.balance.byType.find(
      (b) => b.leaveTypeId === leaveTypeId,
    );
    return type?.leaveTypeName ?? t("unknownLeaveType");
  };

  return (
    <div className="space-y-8">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        actions={
          <>
            {canApprove && (
              <Button asChild variant="outline" className="min-h-11 gap-2">
                <Link href={`/${locale}/approvals`}>
                  <Inbox aria-hidden="true" className="h-4 w-4" />
                  {tNav("approvals")}
                </Link>
              </Button>
            )}
            <Button asChild variant="outline" className="min-h-11 gap-2">
              <Link href={`/${locale}/time-off/calendar`}>
                <Users aria-hidden="true" className="h-4 w-4" />
                {t("teamCalendar")}
              </Link>
            </Button>
            <Button asChild className="min-h-11 gap-2">
              <Link href={`/${locale}/time-off/request`}>
                <Plus aria-hidden="true" className="h-4 w-4" />
                {t("requestLeave")}
              </Link>
            </Button>
          </>
        }
      />

      {loading ? (
        <p
          role="status"
          className="rounded-card border border-border bg-surface p-6 text-sm text-muted-foreground"
        >
          {t("loading")}
        </p>
      ) : error ? (
        <div
          role="alert"
          className="space-y-4 rounded-card border border-border bg-surface p-6"
        >
          <p className="text-sm text-foreground">
            {error === "session" ? t("signInRequired") : t("loadError")}
          </p>
          {error === "session" ? (
            <Button asChild variant="outline">
              <Link href={`/${locale}/sign-in`}>{t("signIn")}</Link>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void fetchData()}>
              {t("retry")}
            </Button>
          )}
        </div>
      ) : (
        data && (
          <>
            <BalanceCards
              balance={data.balance}
              locale={locale}
              typeLabel={typeLabel}
            />
            <BalanceHistory
              balance={data.balance}
              locale={locale}
              typeLabel={typeLabel}
            />
            <RequestsSection
              requests={data.requests}
              cancelError={cancelError}
              cancellingId={cancellingId}
              today={today}
              dateRange={dateRange}
              onCancel={setConfirmCancel}
            />

            {(data.blackouts === null || data.delegations === null) && (
              <p
                role="status"
                className="rounded-input border border-border bg-surface p-4 text-sm text-muted-foreground"
              >
                {t("dataIncomplete")}{" "}
                <button
                  type="button"
                  className="font-medium text-primary underline"
                  onClick={() => void fetchData()}
                >
                  {t("retry")}
                </button>
              </p>
            )}
            <PolicyPanels
              blackouts={data.blackouts}
              delegations={data.delegations}
              dateRange={dateRange}
            />
          </>
        )
      )}
      <ConfirmDialog
        open={confirmCancel !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmCancel(null);
        }}
        title={t("confirmCancel")}
        description={
          confirmCancel
            ? `${confirmCancel.leaveTypeName ?? t("leaveType")} · ${dateRange(confirmCancel.startDate, confirmCancel.endDate)}`
            : ""
        }
        confirmText={t("cancel")}
        cancelText={t("keepRequest")}
        onConfirm={() => {
          // Close at once: the outcome is reported inline on the page.
          if (confirmCancel) void handleCancel(confirmCancel.id);
        }}
      />
    </div>
  );
}
