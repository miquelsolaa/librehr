"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { UserMinus } from "lucide-react";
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
  LAST_ADMIN_CODE,
  type EmployeeProfile,
  type TerminationReason,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { localIsoDate } from "@/lib/format";

/** Offboards an employee on a given date with a coarse reason. */
export function TerminateDialog({
  employeeId,
  onTerminated,
}: {
  employeeId: string;
  onTerminated: (employee: EmployeeProfile) => void;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [termOpen, setTermOpen] = React.useState(false);
  const [termDate, setTermDate] = React.useState(() => localIsoDate());
  const [termReason, setTermReason] = React.useState<TerminationReason>(
    "voluntary_resignation",
  );
  const [termSubmitting, setTermSubmitting] = React.useState(false);
  const [termError, setTermError] = React.useState<
    "terminateError" | "terminateLastAdmin" | null
  >(null);

  const handleTerminate = async (e: React.FormEvent) => {
    e.preventDefault();
    setTermSubmitting(true);
    setTermError(null);
    try {
      const updated = await apiClient.terminateEmployee(employeeId, {
        terminationDate: termDate,
        terminationReason: termReason,
      });
      onTerminated(updated);
      setTermOpen(false);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? err.code
          : undefined;
      setTermError(
        code === LAST_ADMIN_CODE ? "terminateLastAdmin" : "terminateError",
      );
    } finally {
      setTermSubmitting(false);
    }
  };

  return (
    <Dialog open={termOpen} onOpenChange={setTermOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          className="gap-2 border-danger/40 text-danger hover:bg-danger/10"
        >
          <UserMinus className="h-4 w-4" />
          <span>{tProfile("terminateButton")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tProfile("terminateTitle")}</DialogTitle>
          <DialogDescription>
            {tProfile("terminateDescription")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleTerminate} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="term-date"
              className="text-xs font-medium text-foreground"
            >
              {tProfile("terminationDate")}
            </label>
            <Input
              id="term-date"
              type="date"
              required
              value={termDate}
              onChange={(e) => setTermDate(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="term-reason"
              className="text-xs font-medium text-foreground"
            >
              {tProfile("terminationReason")}
            </label>
            <select
              id="term-reason"
              className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
              value={termReason}
              onChange={(e) =>
                setTermReason(e.target.value as TerminationReason)
              }
            >
              <option value="voluntary_resignation">
                {tProfile("voluntaryResignation")}
              </option>
              <option value="dismissal_disciplinary">
                {tProfile("dismissalDisciplinary")}
              </option>
              <option value="dismissal_objective">
                {tProfile("dismissalObjective")}
              </option>
              <option value="contract_expiry">
                {tProfile("contractExpiry")}
              </option>
              <option value="retirement">{tProfile("retirement")}</option>
              <option value="other">{tProfile("other")}</option>
            </select>
          </div>

          {termError && (
            <p role="alert" className="text-sm text-danger">
              {tProfile(termError)}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTermOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" variant="danger" disabled={termSubmitting}>
              {termSubmitting
                ? tCommon("loading")
                : tProfile("confirmTermination")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
