import * as React from "react";
import { useTranslations } from "next-intl";
import { Repeat } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
} from "@librehr/ui";
import {
  ROSTER_GENERATE_MAX_DAYS,
  ROSTER_MAX_EMPLOYEES,
  rosterPeriodDays,
  type EmployeeListItem,
  type ShiftPattern,
} from "@librehr/contracts";
import { daysInMonth, isoDate } from "@librehr/i18n";
import { apiClient } from "@/lib/api-client";
import type { RosterWarningsState } from "./roster-warnings-panel";
import type { CalendarDay } from "./use-roster-month";

interface GenerateRosterDialogProps {
  patterns: ShiftPattern[];
  employees: EmployeeListItem[];
  /** Today in the organization's zone: its month is the default period. */
  today: CalendarDay | null;
  /** Called with the TIM-005 warnings of the saved roster. */
  onGenerated: (warnings: RosterWarningsState) => void;
}

const SELECT_CLASS =
  "flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring";
const LABEL_CLASS = "text-xs font-medium text-foreground";

/** TIM-005: applies a rotation pattern to the chosen employees and period. */
export function GenerateRosterDialog({
  patterns,
  employees,
  today,
  onGenerated,
}: GenerateRosterDialogProps) {
  const t = useTranslations("timeTracking");
  const tCommon = useTranslations("common");

  const [open, setOpen] = React.useState(false);
  const [patternId, setPatternId] = React.useState("");
  const [anchorDate, setAnchorDate] = React.useState("");
  const [startDate, setStartDate] = React.useState("");
  const [endDate, setEndDate] = React.useState("");
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [generating, setGenerating] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    if (!today) return;
    const first = isoDate(today.year, today.month, 1);
    setAnchorDate(first);
    setStartDate(first);
    setEndDate(
      isoDate(today.year, today.month, daysInMonth(today.year, today.month)),
    );
  }, [today]);

  React.useEffect(() => {
    if (patterns[0]) setPatternId(patterns[0].id);
  }, [patterns]);

  // Everyone is preselected, as a rotation usually covers the whole team.
  React.useEffect(() => {
    if (employees.length > 0) setSelectedIds(employees.map((e) => e.id));
  }, [employees]);

  // The API refuses a larger generation; say so before sending it.
  const overLimit =
    selectedIds.length > ROSTER_MAX_EMPLOYEES ||
    (startDate !== "" &&
      endDate !== "" &&
      rosterPeriodDays(startDate, endDate) > ROSTER_GENERATE_MAX_DAYS);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patternId || selectedIds.length === 0 || overLimit) return;
    try {
      setGenerating(true);
      setFailed(false);
      const result = await apiClient.generateShiftRoster({
        patternId,
        anchorDate,
        startDate,
        endDate,
        employeeIds: selectedIds,
      });
      setOpen(false);
      onGenerated({
        warnings: result.warnings,
        warningCount: result.warningCount,
      });
    } catch {
      setFailed(true);
    } finally {
      setGenerating(false);
    }
  };

  const toggle = (id: string, checked: boolean) =>
    setSelectedIds((prev) =>
      checked ? [...prev, id] : prev.filter((x) => x !== id),
    );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <Repeat className="h-4 w-4" aria-hidden="true" />
          <span>{t("generateRosterButton")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("generateRosterButton")}</DialogTitle>
          <DialogDescription>
            {t("generateDialogDescription")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="gen-pattern" className={LABEL_CLASS}>
              {t("selectPattern")}
            </label>
            <select
              id="gen-pattern"
              className={SELECT_CLASS}
              value={patternId}
              onChange={(e) => setPatternId(e.target.value)}
              required
            >
              {patterns.map((p) => (
                <option key={p.id} value={p.id}>
                  {t("patternOption", { name: p.name, days: p.cycleDays })}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="gen-anchor" className={LABEL_CLASS}>
              {t("anchorDate")}
            </label>
            <Input
              id="gen-anchor"
              type="date"
              required
              value={anchorDate}
              onChange={(e) => setAnchorDate(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("anchorDateHint")}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="gen-start" className={LABEL_CLASS}>
                {t("startDate")}
              </label>
              <Input
                id="gen-start"
                type="date"
                required
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="gen-end" className={LABEL_CLASS}>
                {t("endDate")}
              </label>
              <Input
                id="gen-end"
                type="date"
                required
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span id="gen-employees-label" className={LABEL_CLASS}>
              {t("selectEmployees")} ({selectedIds.length})
            </span>
            <div
              role="group"
              aria-labelledby="gen-employees-label"
              className="max-h-32 overflow-y-auto rounded-sm border border-border p-2 space-y-1 text-xs"
            >
              {employees.map((emp) => (
                <label
                  key={emp.id}
                  className="flex items-center gap-2 hover:bg-surface p-1 rounded-sm cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(emp.id)}
                    onChange={(e) => toggle(emp.id, e.target.checked)}
                  />
                  <span>
                    {emp.firstName} {emp.lastName}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <p
            {...(overLimit ? { role: "alert" } : {})}
            className={
              overLimit
                ? "text-sm text-danger"
                : "text-xs text-muted-foreground"
            }
          >
            {t("generateLimits", {
              days: ROSTER_GENERATE_MAX_DAYS,
              employees: ROSTER_MAX_EMPLOYEES,
            })}
          </p>
          {failed && (
            <p role="alert" className="text-sm text-danger">
              {t("shiftGenerateError")}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={generating || overLimit}>
              {generating ? tCommon("loading") : tCommon("confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
