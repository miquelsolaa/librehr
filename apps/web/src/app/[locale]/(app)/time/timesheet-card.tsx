// The month's timesheet table for the time page.
import Link from "next/link";
import { useTranslations } from "next-intl";
import type {
  DayTimesheetSummary,
  PeriodTimesheetResponse,
  TimesheetAnomaly,
} from "@librehr/contracts";
import { formatCalendarDate } from "@/lib/format";

const ANOMALY_LABEL_KEYS = {
  missing_clock_out: "anomalyMissingClockOut",
  unmatched_clock_out: "anomalyUnmatchedClockOut",
  insufficient_rest: "anomalyInsufficientRest",
} as const satisfies Record<TimesheetAnomaly, string>;

/** The day's anomaly kinds; without the optional list, a flagged day reads as a missing clock-out. */
function anomaliesOf(day: DayTimesheetSummary): TimesheetAnomaly[] {
  if (day.anomalies) return day.anomalies;
  return day.hasAnomaly ? ["missing_clock_out"] : [];
}

export function TimesheetCard({
  timesheet,
  loading,
  locale,
  formatMinutes,
}: {
  timesheet: PeriodTimesheetResponse | null;
  loading: boolean;
  locale: string;
  formatMinutes: (mins: number) => string;
}) {
  const t = useTranslations("timeTracking");
  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <h2 className="text-base font-semibold text-foreground">
        {t("timesheetTitle")}
      </h2>

      {loading ? (
        <p
          role="status"
          className="py-12 text-center text-sm text-muted-foreground"
        >
          {t("loadingRecords")}
        </p>
      ) : !timesheet || timesheet.days.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          {t("noRecords")}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs font-semibold uppercase text-muted-foreground">
              <tr>
                <th className="pb-3">{t("date")}</th>
                <th className="pb-3">{t("worked")}</th>
                <th className="pb-3">{t("breaks")}</th>
                <th className="pb-3">{t("expected")}</th>
                <th className="pb-3">{t("overtime")}</th>
                <th className="pb-3 text-right">{t("actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {timesheet.days.map((d) => (
                <tr key={d.date} className="hover:bg-surface">
                  <td className="py-3 font-medium text-foreground">
                    {formatCalendarDate(d.date, locale)}
                    {/* TIM-003/TIM-005: punches to review and short rest. */}
                    {anomaliesOf(d).map((kind) => (
                      <span
                        key={kind}
                        className="ml-2 rounded-sm bg-warning/15 px-1.5 py-0.5 text-xs font-medium text-foreground"
                      >
                        {t(ANOMALY_LABEL_KEYS[kind])}
                      </span>
                    ))}
                  </td>
                  <td className="py-3 text-muted-foreground">
                    {formatMinutes(d.totalWorkedMinutes)}
                  </td>
                  <td className="py-3 text-muted-foreground">
                    {formatMinutes(d.totalBreakMinutes)}
                  </td>
                  <td className="py-3 text-muted-foreground">
                    {d.expectedHours}h
                  </td>
                  <td
                    className={`py-3 font-semibold ${d.overtimeMinutes < 0 ? "text-warning" : "text-success"}`}
                  >
                    {formatMinutes(d.overtimeMinutes)}
                  </td>
                  <td className="py-3 text-right">
                    <Link
                      href={`/${locale}/time/corrections?date=${d.date}`}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      {t("proposeCorrection")}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
