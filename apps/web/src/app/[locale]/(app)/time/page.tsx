"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, PageHeader, Skeleton, StatStrip } from "@librehr/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getStoredSession } from "@/lib/auth";
import { ClockWidget } from "@/components/clock-widget";
import { MonthClosureBanner } from "@/components/month-closure-banner";
import { MonthClosurePanel } from "@/components/month-closure-panel";
import { getApiClient } from "@/lib/api-client";
import { TimeBankCard } from "./time-bank-card";
import { TimeHeaderActions } from "./time-header-actions";
import { TimesheetCard } from "./timesheet-card";
import { localIsoDate } from "@/lib/format";
import type {
  PeriodTimesheetResponse,
  TimeBankSummary,
} from "@librehr/contracts";

/** First day of the viewer's current local month. */
const currentMonthStart = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1);
};

export default function TimeTrackingPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const t = useTranslations("timeTracking");
  const router = useRouter();

  const [timesheet, setTimesheet] =
    React.useState<PeriodTimesheetResponse | null>(null);
  const [timeBank, setTimeBank] = React.useState<TimeBankSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<
    "unavailable" | "schedule" | null
  >(null);
  const [timeBankError, setTimeBankError] = React.useState(false);
  // TIM-004: the month shown (local calendar), never later than this one.
  const [monthStart, setMonthStart] = React.useState(currentMonthStart);
  const [isAdmin, setIsAdmin] = React.useState(false);
  const isCurrentMonth = monthStart.getTime() === currentMonthStart().getTime();
  const monthKey = localIsoDate(monthStart).slice(0, 7);
  const monthLabel = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
  }).format(monthStart);
  const shiftMonth = (delta: number) =>
    setMonthStart((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));

  React.useEffect(() => {
    // Read after mount: the stored profile is not available on the server.
    setIsAdmin(getStoredSession()?.role === "admin");
  }, []);

  const fetchTimesheet = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setTimeBankError(false);
    const session = getStoredSession();
    if (!session) {
      setLoadError("unavailable");
      setLoading(false);
      return;
    }
    // TIM-008: auditors have no own time record; their view is the export.
    if (session.role === "auditor") {
      router.replace(`/${locale}/time/export`);
      return;
    }

    try {
      // Local days: toISOString() would shift the month by a day in UTC+ zones.
      const startOfMonth = localIsoDate(monthStart);
      const endOfMonth = localIsoDate(
        new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0),
      );

      const client = getApiClient();
      const [tsRes, tbRes] = await Promise.all([
        client.getTimesheet({
          startDate: startOfMonth,
          endDate: endOfMonth,
        }),
        client.getTimeBank().catch(() => {
          setTimeBankError(true);
          return null;
        }),
      ]);

      setTimesheet(tsRes);
      setTimeBank(tbRes);
    } catch (error: unknown) {
      setTimesheet(null);
      setTimeBank(null);
      setLoadError(
        typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "SCHEDULE_NOT_CONFIGURED"
          ? "schedule"
          : "unavailable",
      );
    } finally {
      setLoading(false);
    }
  }, [router, locale, monthStart]);

  React.useEffect(() => {
    void fetchTimesheet();
  }, [fetchTimesheet]);

  const formatMinutes = (mins: number) => {
    const abs = Math.abs(mins);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    const sign = mins < 0 ? "−" : "";
    return `${sign}${h}h ${m}m`;
  };

  const figure = (value: string) =>
    loading ? <Skeleton className="h-7 w-20" /> : value;

  return (
    <div className="space-y-8">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        actions={<TimeHeaderActions locale={locale} />}
      />

      <section className="rounded-card border border-border bg-surface p-5">
        <ClockWidget
          onClockChange={() => void fetchTimesheet()}
          sessions={
            timesheet?.days.find((d) => d.date === localIsoDate())?.sessions
          }
        />
      </section>

      <nav
        aria-label={t("monthNavigation")}
        className="flex items-center justify-between gap-2"
      >
        <Button
          variant="ghost"
          className="min-h-11 gap-1"
          onClick={() => shiftMonth(-1)}
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          <span className="sr-only sm:not-sr-only">{t("previousMonth")}</span>
        </Button>
        <h2
          aria-live="polite"
          className="text-center text-base font-semibold capitalize text-foreground"
        >
          {monthLabel}
        </h2>
        <Button
          variant="ghost"
          className="min-h-11 gap-1"
          disabled={isCurrentMonth}
          onClick={() => shiftMonth(1)}
        >
          <span className="sr-only sm:not-sr-only">{t("nextMonth")}</span>
          <ChevronRight aria-hidden="true" className="h-4 w-4" />
        </Button>
      </nav>

      {timesheet?.closure && !loadError && (
        <MonthClosureBanner
          closure={timesheet.closure}
          locale={locale}
          formatMinutes={formatMinutes}
        />
      )}

      {isAdmin && (
        <MonthClosurePanel
          month={monthKey}
          monthLabel={monthLabel}
          monthEnded={!isCurrentMonth}
          locale={locale}
          onChanged={() => void fetchTimesheet()}
        />
      )}

      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-surface p-5"
        >
          <p className="text-sm text-foreground">
            {t(
              loadError === "schedule"
                ? "scheduleNotConfigured"
                : "timesheetUnavailable",
            )}
          </p>
          <Button variant="outline" onClick={() => void fetchTimesheet()}>
            {t("retry")}
          </Button>
        </div>
      )}
      {timeBankError && !loadError && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("timeBankUnavailable")}
        </p>
      )}
      {!loadError && (
        <>
          {/* The month in one strip: worked leads, against what was expected. */}
          <StatStrip
            aria-busy={loading || undefined}
            items={[
              {
                label: t("periodWorked"),
                value: figure(
                  formatMinutes(timesheet?.totalWorkedMinutes ?? 0),
                ),
                hint: loading
                  ? undefined
                  : `${t("expected")}: ${timesheet?.totalExpectedHours ?? 0}h`,
              },
              {
                label: t("periodBreaks"),
                value: figure(formatMinutes(timesheet?.totalBreakMinutes ?? 0)),
              },
              {
                label: t("periodOvertime"),
                value: figure(
                  formatMinutes(timesheet?.totalOvertimeMinutes ?? 0),
                ),
              },
            ]}
          />

          {/* Time Bank & Compensatory Rest (TIM-012) */}
          {timeBank && (
            <TimeBankCard timeBank={timeBank} formatMinutes={formatMinutes} />
          )}

          <TimesheetCard
            timesheet={timesheet}
            loading={loading}
            locale={locale}
            formatMinutes={formatMinutes}
          />
        </>
      )}
    </div>
  );
}
