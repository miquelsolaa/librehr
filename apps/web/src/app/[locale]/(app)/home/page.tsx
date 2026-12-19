"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, PageHeader, Skeleton } from "@librehr/ui";
import { ClockWidget, type DaySession } from "@/components/clock-widget";
import { useClockStatus } from "@/components/clock-status-provider";
import { useShellUser } from "@/components/me-provider";
import { HomeAway } from "@/components/home-away";
import { formatNumber, localIsoDate } from "@/lib/format";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import type { LeaveTypeBalance } from "@librehr/contracts";

const linkClass =
  "inline-flex min-h-11 items-center text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring rounded-input";

export default function HomePage() {
  const t = useTranslations("home");
  const tTime = useTranslations("timeTracking");
  const locale = String(useParams()?.["locale"] ?? "ca");
  const [session, setSession] =
    React.useState<ReturnType<typeof getStoredSession>>(null);
  const [ready, setReady] = React.useState(false);
  const [today, setToday] = React.useState<string | null>(null);
  // LEA-005: one balance per leave type (unassigned legacy entries last).
  const [balance, setBalance] = React.useState<LeaveTypeBalance[] | null>(null);
  const [balanceError, setBalanceError] = React.useState(false);

  // Only the latest request may update the page, and none after unmount.
  const requestRef = React.useRef(0);
  React.useEffect(() => () => void (requestRef.current += 1), []);

  const loadBalance = React.useCallback(async () => {
    const request = ++requestRef.current;
    setBalanceError(false);
    setBalance(null);
    try {
      const result = await getApiClient().getLeaveBalance();
      // Remaining days only mean something for entitlements (a policy) and
      // for legacy unassigned days still to be re-booked.
      if (request === requestRef.current)
        setBalance(
          result.byType.filter(
            (b) =>
              b.entitled || (b.leaveTypeId === null && b.currentBalance !== 0),
          ),
        );
    } catch {
      if (request === requestRef.current) setBalanceError(true);
    }
  }, []);

  React.useEffect(() => {
    const current = getStoredSession();
    setSession(current);
    // Formatted in the browser so the date is the viewer's local day.
    setToday(
      new Intl.DateTimeFormat(locale, {
        weekday: "long",
        day: "numeric",
        month: "long",
      }).format(new Date()),
    );
    setReady(true);
    // TIM-008: auditors have no own leave or time record.
    if (current && current.role !== "auditor") void loadBalance();
  }, [locale, loadBalance]);

  // Today's sessions feed the ring only. Without them (no schedule yet, or
  // the request failed) the ring still shows the current stretch.
  const { lastEvent } = useClockStatus();
  const lastEventId = lastEvent?.id;
  const [sessions, setSessions] = React.useState<readonly DaySession[]>();
  React.useEffect(() => {
    if (!session || session.role === "auditor") return;
    let current = true;
    const today = localIsoDate();
    getApiClient()
      .getTimesheet({ startDate: today, endDate: today })
      .then((sheet) => {
        if (current)
          setSessions(sheet.days.find((d) => d.date === today)?.sessions);
      })
      .catch(() => {
        if (current) setSessions(undefined);
      });
    return () => {
      current = false;
    };
  }, [session, lastEventId]);

  const balanceLoading = balance === null && !balanceError;
  // The greeting names the account the API confirms, never the cached
  // profile: on a shared computer that may belong to an earlier session.
  const greetingName = useShellUser()?.name;

  return (
    <div className="space-y-8">
      <PageHeader
        title={
          greetingName ? t("welcome", { name: greetingName }) : t("homeTitle")
        }
        description={today ?? undefined}
      />
      {!ready ? (
        <div aria-busy="true" className="grid gap-5 md:grid-cols-[3fr_2fr]">
          <Skeleton className="h-40 rounded-card" />
          <Skeleton className="h-40 rounded-card" />
        </div>
      ) : !session ? (
        <section className="rounded-card border border-border bg-surface p-6 space-y-3">
          <p>{t("signInPrompt")}</p>
          <Button asChild>
            <Link href={`/${locale}/sign-in`}>{t("signIn")}</Link>
          </Button>
        </section>
      ) : session.role === "auditor" ? (
        <section
          aria-labelledby="home-inspection"
          className="space-y-3 rounded-card border border-border bg-surface p-6"
        >
          <h2
            id="home-inspection"
            className="text-base font-semibold text-foreground"
          >
            {tTime("inspectorRoleNotice")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {tTime("inspectorAuditLogNotice")}
          </p>
          <Button asChild>
            <Link href={`/${locale}/time/export`}>{tTime("exportTitle")}</Link>
          </Button>
        </section>
      ) : (
        <div className="grid items-start gap-5 md:grid-cols-[3fr_2fr]">
          <section
            aria-labelledby="home-time"
            className="rounded-card border border-border bg-surface p-6"
          >
            {/* The clock's own status line is the visible title of this block. */}
            <h2 id="home-time" className="sr-only">
              {t("yourTime")}
            </h2>
            <div className="space-y-4">
              <ClockWidget sessions={sessions} />
              <Link className={linkClass} href={`/${locale}/time`}>
                {t("viewTime")}
              </Link>
            </div>
          </section>
          <section
            aria-labelledby="home-time-off"
            aria-busy={balanceLoading || undefined}
            className="space-y-4 rounded-card border border-border bg-surface p-6"
          >
            <h2
              id="home-time-off"
              className="text-base font-semibold text-foreground"
            >
              {t("yourTimeOff")}
            </h2>
            {balanceError ? (
              <div role="alert" className="space-y-2 text-sm">
                <p>{t("balanceUnavailable")}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void loadBalance()}
                >
                  {t("retryHome")}
                </Button>
              </div>
            ) : balance === null ? (
              <Skeleton className="h-10 w-40" />
            ) : balance.length === 0 ? (
              <p className="flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold tracking-tight tabular-nums text-foreground">
                  {formatNumber(0, locale)}
                </span>
                <span className="text-sm text-muted-foreground">
                  {t("daysRemaining")}
                </span>
              </p>
            ) : (
              <dl className="space-y-3">
                {balance.map((b) => (
                  <div key={b.leaveTypeId ?? "unassigned"}>
                    <dt className="text-sm text-muted-foreground">
                      {b.leaveTypeId === null
                        ? t("unassignedBalance")
                        : (b.leaveTypeName ?? t("unknownLeaveType"))}
                    </dt>
                    <dd className="flex items-baseline gap-2">
                      <span className="font-display text-3xl font-semibold tracking-tight tabular-nums text-foreground">
                        {formatNumber(b.currentBalance, locale)}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {t("daysRemaining")}
                      </span>
                    </dd>
                    {b.leaveTypeId === null && (
                      <dd className="text-sm text-muted-foreground">
                        {t("unassignedHelp")}
                      </dd>
                    )}
                  </div>
                ))}
              </dl>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button asChild>
                <Link href={`/${locale}/time-off/request`}>
                  {t("requestLeave")}
                </Link>
              </Button>
              <Link className={linkClass} href={`/${locale}/time-off`}>
                {t("viewTimeOff")}
              </Link>
            </div>
          </section>
          <div className="md:col-span-2">
            <HomeAway locale={locale} />
          </div>
        </div>
      )}
    </div>
  );
}
