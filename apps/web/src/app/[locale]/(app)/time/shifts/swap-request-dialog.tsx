import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowLeftRight } from "lucide-react";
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
import type { EmployeeListItem } from "@librehr/contracts";
import { isoDate } from "@librehr/i18n";
import { apiClient } from "@/lib/api-client";
import type { CalendarDay } from "./use-roster-month";

interface SwapRequestDialogProps {
  employees: EmployeeListItem[];
  /** Today in the organization's zone: the default for both dates. */
  today: CalendarDay | null;
  onRequested: () => void;
}

/** TIM-004: an employee asks to swap one of their shifts with a colleague. */
export function SwapRequestDialog({
  employees,
  today,
  onRequested,
}: SwapRequestDialogProps) {
  const t = useTranslations("timeTracking");
  const tCommon = useTranslations("common");

  const [open, setOpen] = React.useState(false);
  const [targetEmpId, setTargetEmpId] = React.useState("");
  const [myShiftDate, setMyShiftDate] = React.useState("");
  const [targetShiftDate, setTargetShiftDate] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [requesting, setRequesting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    if (!today) return;
    const todayStr = isoDate(today.year, today.month, today.day);
    setMyShiftDate(todayStr);
    setTargetShiftDate(todayStr);
  }, [today]);

  React.useEffect(() => {
    if (employees[1]) setTargetEmpId(employees[1].id);
  }, [employees]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetEmpId || !myShiftDate || !targetShiftDate) return;
    try {
      setRequesting(true);
      setFailed(false);
      await apiClient.createShiftSwap({
        targetEmployeeId: targetEmpId,
        requesterDate: myShiftDate,
        targetDate: targetShiftDate,
        reason: reason || undefined,
      });
      setOpen(false);
      setReason("");
      onRequested();
    } catch {
      setFailed(true);
    } finally {
      setRequesting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="gap-2">
          <ArrowLeftRight className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>{t("requestSwapButton")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("requestSwapButton")}</DialogTitle>
          <DialogDescription>{t("swapDialogDescription")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="swap-target"
              className="text-xs font-medium text-foreground"
            >
              {t("targetColleague")}
            </label>
            <select
              id="swap-target"
              className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
              value={targetEmpId}
              onChange={(e) => setTargetEmpId(e.target.value)}
              required
            >
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.firstName} {e.lastName}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="swap-my-date"
                className="text-xs font-medium text-foreground"
              >
                {t("myShiftDate")}
              </label>
              <Input
                id="swap-my-date"
                type="date"
                required
                value={myShiftDate}
                onChange={(e) => setMyShiftDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="swap-target-date"
                className="text-xs font-medium text-foreground"
              >
                {t("targetShiftDate")}
              </label>
              <Input
                id="swap-target-date"
                type="date"
                required
                value={targetShiftDate}
                onChange={(e) => setTargetShiftDate(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="swap-reason"
              className="text-xs font-medium text-foreground"
            >
              {t("swapReason")}
            </label>
            <Input
              id="swap-reason"
              placeholder={t("swapReasonPlaceholder")}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>

          {failed && (
            <p role="alert" className="text-sm text-danger">
              {t("shiftSwapError")}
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
            <Button type="submit" disabled={requesting}>
              {requesting ? tCommon("loading") : tCommon("confirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
