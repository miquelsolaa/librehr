import { useTranslations } from "next-intl";
import { Moon } from "lucide-react";
import type { ShiftAssignment } from "@librehr/contracts";

/** One day of one employee in the roster grid. */
export function ShiftBadge({
  assignment,
}: {
  assignment: ShiftAssignment | undefined;
}) {
  const t = useTranslations("timeTracking");

  if (!assignment || !assignment.shiftCode || assignment.shiftCode === "OFF") {
    return (
      <span className="inline-block w-full py-1 text-center tabular-nums text-xs text-muted-foreground/50 rounded-sm bg-surface">
        -
      </span>
    );
  }

  if (assignment.shiftCode === "M") {
    return (
      <span
        className="inline-block w-full py-1 text-center tabular-nums font-bold text-xs rounded-sm text-foreground bg-brand-accent/25"
        title={t("shiftMorning")}
      >
        M
      </span>
    );
  }

  if (assignment.shiftCode === "T") {
    return (
      <span
        className="inline-block w-full py-1 text-center tabular-nums font-bold text-xs rounded-sm text-foreground bg-info/15"
        title={t("shiftAfternoon")}
      >
        T
      </span>
    );
  }

  if (assignment.shiftCode === "N") {
    return (
      <span
        className="inline-flex items-center justify-center gap-0.5 w-full py-1 text-center tabular-nums font-bold text-xs rounded-sm text-foreground bg-foreground/15"
        title={t("shiftNight")}
      >
        <Moon className="h-2.5 w-2.5" aria-hidden="true" />N
      </span>
    );
  }

  return (
    <span className="inline-block w-full py-1 text-center tabular-nums font-bold text-xs rounded-sm text-primary-foreground bg-primary/80">
      {assignment.shiftCode}
    </span>
  );
}
