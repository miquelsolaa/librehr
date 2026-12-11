import * as React from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@librehr/ui";
import type { EmployeeListItem, ShiftAssignment } from "@librehr/contracts";
import { isoDate } from "@librehr/i18n";
import { formatCalendarDate } from "@/lib/format";
import { ShiftBadge } from "./shift-badge";
import type { RosterEmployee } from "./use-roster-month";

interface RosterGridProps {
  locale: string;
  year: number;
  /** 1-indexed. */
  month: number;
  monthLength: number;
  employees: EmployeeListItem[];
  assignments: ShiftAssignment[];
  templateCount: number;
  refreshing: boolean;
  onPreviousMonth: () => void;
  onNextMonth: () => void;
}

/**
 * The month matrix: one row per employee, one column per day. Memoised, so
 * typing in a dialog or deciding a swap does not re-render every cell.
 */
export const RosterGrid = React.memo(function RosterGrid({
  locale,
  year,
  month,
  monthLength,
  employees,
  assignments,
  templateCount,
  refreshing,
  onPreviousMonth,
  onNextMonth,
}: RosterGridProps) {
  const t = useTranslations("timeTracking");
  const fallbackName = t("colEmployee");

  const daysArray = React.useMemo(
    () => Array.from({ length: monthLength }, (_, i) => i + 1),
    [monthLength],
  );

  // Employee and date -> assignment
  const assignmentMap = React.useMemo(() => {
    const map = new Map<string, ShiftAssignment>();
    for (const a of assignments) map.set(`${a.employeeId}_${a.date}`, a);
    return map;
  }, [assignments]);

  // The directory, or whoever the roster names when the directory is empty.
  const rosterEmployees = React.useMemo<RosterEmployee[]>(
    () =>
      employees.length > 0
        ? employees
        : Array.from(new Set(assignments.map((a) => a.employeeId))).map(
            (id) => {
              const item = assignments.find((a) => a.employeeId === id);
              return {
                id,
                firstName: item?.employeeName?.split(" ")[0] ?? fallbackName,
                lastName:
                  item?.employeeName?.split(" ").slice(1).join(" ") ?? "",
              };
            },
          ),
    [employees, assignments, fallbackName],
  );

  return (
    <div className="rounded-card border border-border bg-surface overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-4 border-b border-border bg-surface gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              aria-label={t("previousMonth")}
              onClick={onPreviousMonth}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <span className="font-semibold text-sm text-foreground px-1">
              {formatCalendarDate(isoDate(year, month, 1), locale, {
                dateStyle: undefined,
                month: "long",
                year: "numeric",
              })}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              aria-label={t("nextMonth")}
              onClick={onNextMonth}
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>

          <span className="text-xs text-muted-foreground">
            (
            {t("rosterSummary", {
              employees: rosterEmployees.length,
              templates: templateCount,
            })}
            )
          </span>
        </div>

        {/* Legend */}
        <div className="flex items-center gap-3 text-xs">
          <div className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-brand-accent" />
            <span>{t("legendMorning")}</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-info" />
            <span>{t("legendAfternoon")}</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-foreground/70" />
            <span>{t("legendNight")}</span>
          </div>
          <div className="flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/40" />
            <span>{t("shiftRest")}</span>
          </div>
        </div>
      </div>

      {/* Focusable so keyboard users can scroll the wide roster. */}
      <div
        className="overflow-x-auto focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
        role="region"
        aria-label={t("tabRoster")}
        aria-busy={refreshing || undefined}
        tabIndex={0}
      >
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="border-b border-border bg-surface font-semibold text-muted-foreground">
              <th className="sticky left-0 bg-surface backdrop-blur-sm z-10 px-3 py-2 w-48 border-r border-border">
                {t("colEmployee")}
              </th>
              {daysArray.map((day) => (
                <th
                  key={day}
                  className="px-1 py-2 text-center min-w-[28px] border-r border-border/50"
                >
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rosterEmployees.length === 0 ? (
              <tr>
                <td
                  colSpan={monthLength + 1}
                  className="p-8 text-center text-muted-foreground"
                >
                  {t("rosterEmpty", { action: t("generateRosterButton") })}
                </td>
              </tr>
            ) : (
              rosterEmployees.map((emp) => (
                <tr key={emp.id} className="hover:bg-surface transition-colors">
                  <td className="sticky left-0 bg-surface z-10 px-3 py-2 font-medium text-foreground truncate border-r border-border">
                    {emp.firstName} {emp.lastName}
                  </td>
                  {daysArray.map((day) => (
                    <td
                      key={day}
                      className="p-1 border-r border-border/40 text-center"
                    >
                      <ShiftBadge
                        assignment={assignmentMap.get(
                          `${emp.id}_${isoDate(year, month, day)}`,
                        )}
                      />
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});
