// Time bank and compensatory rest summary card (TIM-012) for the time page.
import { useTranslations } from "next-intl";
import { Hourglass } from "lucide-react";
import type { TimeBankSummary } from "@librehr/contracts";

export function TimeBankCard({
  timeBank,
  formatMinutes,
}: {
  timeBank: TimeBankSummary;
  formatMinutes: (mins: number) => string;
}) {
  const t = useTranslations("timeTracking");
  return (
    <div className="rounded-card border border-border bg-surface p-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-border pb-4 mb-4">
        <div className="flex items-center gap-3">
          <Hourglass className="h-5 w-5 text-info" />
          <div>
            <h2 className="text-base font-semibold text-foreground">
              {t("timeBankTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("timeBankSubtitle")}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("timeBankBalance")}:
          </span>
          <span className="rounded-full bg-info/10 px-3 py-1 tabular-nums text-sm font-bold text-info">
            {timeBank.currentBalanceHoursFormatted}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-lg bg-surface p-4">
          <span className="text-xs text-muted-foreground">
            {t("timeBankAccrued")}
          </span>
          <p className="mt-1 tabular-nums text-lg font-bold text-foreground">
            {formatMinutes(timeBank.totalAccruedMinutes)}
          </p>
        </div>
        <div className="rounded-lg bg-surface p-4">
          <span className="text-xs text-muted-foreground">
            {t("timeBankCompensated")}
          </span>
          <p className="mt-1 tabular-nums text-lg font-bold text-foreground">
            {formatMinutes(timeBank.totalCompensatedMinutes)}
          </p>
        </div>
      </div>
    </div>
  );
}
