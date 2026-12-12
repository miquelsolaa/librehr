// The balance cards and the balance history ledger of the time off page.
import { useTranslations } from "next-intl";
import type { LeaveBalanceSummary } from "@librehr/contracts";
import { formatCalendarDate, formatNumber } from "@/lib/format";

export function BalanceCards({
  balance,
  locale,
  typeLabel,
}: {
  balance: LeaveBalanceSummary;
  locale: string;
  typeLabel: (leaveTypeId: string | null | undefined) => string;
}) {
  const t = useTranslations("timeOff");
  return (
    <section
      aria-labelledby="balances-heading"
      className="overflow-hidden rounded-card border border-border bg-surface"
    >
      <h2 id="balances-heading" className="sr-only">
        {t("currentBalance")}
      </h2>
      {(balance.byType.length > 0
        ? balance.byType
        : [
            // No entries yet: one empty balance, not a blank card.
            {
              ...balance,
              leaveTypeId: undefined,
              entitled: true,
            },
          ]
      ).map((b, index) => {
        // A type without a policy (sick leave, statutory permits) is
        // not an entitlement: show the days taken, not a balance.
        const taken = b.leaveTypeId !== null && !b.entitled;
        return (
          <div
            key={b.leaveTypeId ?? "unassigned"}
            className={`grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] ${index > 0 ? "border-t border-border" : ""}`}
          >
            <div className="bg-accent p-6 sm:p-7">
              <h3 className="text-base font-semibold text-foreground">
                {b.leaveTypeId === undefined
                  ? t("currentBalance")
                  : typeLabel(b.leaveTypeId)}
              </h3>
              <p className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-semibold tracking-tight tabular-nums text-foreground">
                  {formatNumber(taken ? b.totalUsed : b.currentBalance, locale)}
                </span>{" "}
                <span className="text-sm text-muted-foreground">
                  {taken ? t("daysTaken") : t("days")}
                </span>
              </p>
              {b.leaveTypeId === null && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {t("unassignedHelp")}
                </p>
              )}
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-5 p-5 sm:grid-cols-3 sm:p-7 lg:grid-cols-5">
              {(
                [
                  ["totalAccrued", b.totalAccrued],
                  ["totalUsed", b.totalUsed],
                  ["totalCarryover", b.totalCarryover],
                  ["totalAdjustments", b.totalAdjustments],
                  ["totalExpired", b.totalExpired],
                ] as const
              ).map(([key, value]) => (
                <div key={key} className="min-w-0">
                  <dt className="text-xs leading-5 text-muted-foreground">
                    {t(key)}
                  </dt>
                  <dd className="mt-2 text-xl font-semibold tabular-nums text-foreground">
                    {formatNumber(value, locale)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
    </section>
  );
}

export function BalanceHistory({
  balance,
  locale,
  typeLabel,
}: {
  balance: LeaveBalanceSummary;
  locale: string;
  typeLabel: (leaveTypeId: string | null | undefined) => string;
}) {
  const t = useTranslations("timeOff");
  return (
    <section
      aria-labelledby="balance-history"
      className="overflow-hidden rounded-card border border-border bg-surface"
    >
      <div className="border-b border-border px-5 py-4 sm:px-6">
        <h2
          id="balance-history"
          className="text-base font-semibold text-foreground"
        >
          {t("balanceHistory")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("balanceHistoryDescription")}
        </p>
      </div>
      {balance.entries.length === 0 ? (
        <p className="px-6 py-6 text-sm text-muted-foreground">
          {t("noBalanceEntries")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {balance.entries.map((entry) => {
            const label = [
              "accrual",
              "usage",
              "adjustment",
              "carryover",
              "forfeit",
              "expiry",
              "reversal",
            ].includes(entry.entryType)
              ? t(`ledger.${entry.entryType}`)
              : entry.entryType;
            const amount = new Intl.NumberFormat(locale, {
              maximumFractionDigits: 2,
            }).format(Math.abs(entry.amount));
            return (
              <li
                key={entry.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-5 py-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)_auto_7.5rem] sm:px-6"
              >
                <span className="col-span-2 tabular-nums text-muted-foreground sm:col-span-1">
                  {formatCalendarDate(entry.effectiveDate, locale)}
                </span>
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{label}</p>
                  <p className="text-muted-foreground">
                    {typeLabel(entry.leaveTypeId)}
                  </p>
                  {entry.note && (
                    <p className="text-muted-foreground">{entry.note}</p>
                  )}
                </div>
                <span className="text-right font-medium tabular-nums text-foreground">
                  {entry.amount < 0 ? "−" : entry.amount > 0 ? "+" : ""}
                  {amount}{" "}
                  {entry.unit === "days"
                    ? t("days")
                    : entry.unit === "hours"
                      ? t("ledgerHours")
                      : entry.unit}
                </span>
                {entry.balanceAfter !== undefined && (
                  <span className="col-span-2 text-right tabular-nums text-muted-foreground sm:col-span-1">
                    {t("balanceAfter", {
                      value: formatNumber(entry.balanceAfter, locale),
                    })}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
