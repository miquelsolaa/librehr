// Blackout periods and approval delegations panels of the time off page. A
// null list means that fetch failed; the page shows a retry notice for it.
import { useTranslations } from "next-intl";
import { ShieldAlert, UserCheck } from "lucide-react";
import type { ApprovalDelegation, BlackoutPeriod } from "@librehr/contracts";

export function PolicyPanels({
  blackouts,
  delegations,
  dateRange,
}: {
  blackouts: BlackoutPeriod[] | null;
  delegations: ApprovalDelegation[] | null;
  dateRange: (start: string, end: string) => string;
}) {
  const t = useTranslations("timeOff");
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section
        aria-labelledby="blackouts"
        className="rounded-card border border-border bg-surface p-5 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-primary"
          />
          <div>
            <h2
              id="blackouts"
              className="text-base font-semibold text-foreground"
            >
              {t("blackoutTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("blackoutSubtitle")}
            </p>
          </div>
        </div>
        {blackouts !== null &&
          (blackouts.length ? (
            <ul className="mt-4 divide-y divide-border">
              {blackouts.map((bo) => (
                <li
                  key={bo.id}
                  className="flex flex-wrap justify-between gap-2 py-3 text-sm"
                >
                  <span>{bo.reason}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {dateRange(bo.startDate, bo.endDate)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-5 text-sm text-muted-foreground">
              {t("noBlackouts")}
            </p>
          ))}
      </section>
      <section
        aria-labelledby="delegations"
        className="rounded-card border border-border bg-surface p-5 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <UserCheck
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-primary"
          />
          <div>
            <h2
              id="delegations"
              className="text-base font-semibold text-foreground"
            >
              {t("delegationTitle")}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("delegationSubtitle")}
            </p>
          </div>
        </div>
        {delegations !== null &&
          (delegations.length ? (
            <ul className="mt-4 divide-y divide-border">
              {delegations.map((del) => (
                <li key={del.id} className="space-y-1 py-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span>
                      {t("delegate")}: {del.delegateName ?? "—"}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {dateRange(del.startDate, del.endDate)}
                    </span>
                  </div>
                  {del.reason && (
                    <p className="text-muted-foreground">{del.reason}</p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-5 text-sm text-muted-foreground">
              {t("noDelegations")}
            </p>
          ))}
      </section>
    </div>
  );
}
