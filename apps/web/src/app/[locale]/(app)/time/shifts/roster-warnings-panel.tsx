import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { Button } from "@librehr/ui";
import type { EmployeeListItem, RosterWarning } from "@librehr/contracts";
import { formatCalendarDate, formatHours } from "@/lib/format";

/** Warnings of the last roster change, with how many the API left out. */
export interface RosterWarningsState {
  warnings: RosterWarning[];
  warningCount: number;
}

interface RosterWarningsPanelProps {
  state: RosterWarningsState;
  employees: EmployeeListItem[];
  locale: string;
  onDismiss: () => void;
}

/**
 * TIM-005: what a roster change broke (minimum rest, maximum daily,
 * weekly or annual hours). The change is already saved: this informs, never blocks.
 */
export function RosterWarningsPanel({
  state,
  employees,
  locale,
  onDismiss,
}: RosterWarningsPanelProps) {
  const t = useTranslations("timeTracking");
  const names = new Map(
    employees.map((e) => [e.id, `${e.firstName} ${e.lastName}`]),
  );
  const hours = (minutes: number) => formatHours(minutes / 60, locale);
  const describe = (warning: RosterWarning) => {
    const name =
      names.get(warning.employeeId) ?? t("rosterWarningUnknownEmployee");
    const date = formatCalendarDate(warning.date, locale);
    switch (warning.kind) {
      case "minimum_rest":
        return t("rosterWarningRest", {
          name,
          date,
          rest: hours(warning.restMinutes),
          required: hours(warning.requiredMinutes),
        });
      case "maximum_daily_hours":
        return t("rosterWarningDaily", {
          name,
          date,
          worked: hours(warning.workedMinutes),
          limit: hours(warning.limitMinutes),
        });
      case "maximum_weekly_hours":
        return t("rosterWarningWeekly", {
          name,
          date,
          worked: hours(warning.workedMinutes),
          limit: hours(warning.limitMinutes),
        });
      case "maximum_annual_hours":
        return t("rosterWarningAnnual", {
          name,
          date,
          worked: hours(warning.workedMinutes),
          limit: hours(warning.limitMinutes),
        });
    }
  };
  const hidden = state.warningCount - state.warnings.length;

  return (
    <section
      role="status"
      aria-labelledby="roster-warnings-title"
      className="space-y-3 rounded-card border border-warning/40 bg-warning/10 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-warning"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <h2 id="roster-warnings-title" className="text-sm font-semibold">
              {t("rosterWarningsTitle")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t("rosterWarningsIntro")}
            </p>
          </div>
        </div>
        <Button type="button" variant="outline" onClick={onDismiss}>
          {t("rosterWarningsDismiss")}
        </Button>
      </div>
      <ul className="list-disc space-y-1 pl-10 text-sm">
        {state.warnings.map((warning) => (
          <li key={`${warning.employeeId}-${warning.kind}-${warning.date}`}>
            {describe(warning)}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("rosterWarningsMore", { count: hidden })}
        </p>
      )}
    </section>
  );
}
