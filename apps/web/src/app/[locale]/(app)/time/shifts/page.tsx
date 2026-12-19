"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { ErrorState, PageHeader, Skeleton, StatStrip } from "@librehr/ui";
import { formatHours } from "@/lib/format";
import { GenerateRosterDialog } from "./generate-roster-dialog";
import {
  RosterWarningsPanel,
  type RosterWarningsState,
} from "./roster-warnings-panel";
import { RosterGrid } from "./roster-grid";
import { SwapRequestDialog } from "./swap-request-dialog";
import { SwapsList } from "./swaps-list";
import { useRosterMonth } from "./use-roster-month";

export default function ShiftRosterPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string) ?? "ca";
  const t = useTranslations("timeTracking");
  const tNav = useTranslations("nav");
  const tApprovals = useTranslations("approvals");
  const roster = useRosterMonth();
  const [activeTab, setActiveTab] = React.useState<"grid" | "swaps">("grid");
  // TIM-005: warnings of the last roster change (generation or swap).
  const [warnings, setWarnings] = React.useState<RosterWarningsState | null>(
    null,
  );
  const showWarnings = (state: RosterWarningsState | null) =>
    setWarnings(state && state.warningCount > 0 ? state : null);

  const { assignments, swaps, patterns, loaded } = roster;

  // Metrics computation
  const totalAssigned = assignments.length;
  const nightShiftsCount = assignments.filter(
    (a) => a.shiftType === "night" || a.shiftCode === "N",
  ).length;
  // Statutory night time (22:00 to 06:00, ET art. 36) of each shift's real
  // times, as the API computes it.
  const totalNightMinutes = assignments.reduce(
    (sum, a) => sum + (a.nightMinutes ?? 0),
    0,
  );
  const pendingSwaps = swaps.filter((s) => s.status === "pending").length;

  if (roster.loadError) {
    return (
      <ErrorState
        title={t("shiftsLoadError")}
        description={t("shiftsLoadErrorDescription")}
        retryLabel={t("retry")}
        onRetry={roster.retryLoad}
      />
    );
  }

  const figure = (ready: boolean, value: React.ReactNode) =>
    ready ? value : <Skeleton className="h-7 w-16" />;

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/time`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {tNav("time")}
          </Link>
        }
        title={t("shiftsTitle")}
        description={t("shiftsSubtitle")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SwapRequestDialog
              employees={roster.employees}
              today={roster.today}
              onRequested={() => void roster.reloadSwaps()}
            />
            <GenerateRosterDialog
              patterns={patterns}
              employees={roster.employees}
              today={roster.today}
              onGenerated={(state) => {
                showWarnings(state);
                void roster.reloadAssignments();
              }}
            />
          </div>
        }
      />

      {/* The roster period in one strip. */}
      <StatStrip
        aria-busy={roster.refreshing || !loaded.swaps || undefined}
        items={[
          {
            label: t("shiftsTotal"),
            value: figure(loaded.assignments, totalAssigned),
          },
          {
            label: t("shiftsNightHours"),
            value: figure(
              loaded.assignments,
              formatHours(totalNightMinutes / 60, locale),
            ),
            hint: t("nightShiftsCount", { count: nightShiftsCount }),
          },
          {
            label: t("shiftsPendingSwaps"),
            value: figure(loaded.swaps, pendingSwaps),
            hint: t("restValidation"),
          },
          {
            label: t("shiftsRotations"),
            value: patterns[0]?.name ?? t("noActivePattern"),
            hint: patterns[0]
              ? t("patternCycle", { days: patterns[0].cycleDays })
              : undefined,
            text: true,
          },
        ]}
      />

      {/* Tabs */}
      <div className="flex border-b border-border gap-4 text-sm font-medium">
        <button
          type="button"
          onClick={() => setActiveTab("grid")}
          className={`pb-2 transition-colors ${
            activeTab === "grid"
              ? "border-b-2 border-primary text-primary font-bold"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {t("tabRoster")}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("swaps")}
          className={`pb-2 transition-colors flex items-center gap-1.5 ${
            activeTab === "swaps"
              ? "border-b-2 border-primary text-primary font-bold"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <span>{t("tabSwaps")}</span>
          {pendingSwaps > 0 && (
            <span className="rounded-full bg-primary/20 px-1.5 py-0.2 text-xs font-bold text-primary">
              {pendingSwaps}
            </span>
          )}
        </button>
      </div>

      {warnings && (
        <RosterWarningsPanel
          state={warnings}
          employees={roster.employees}
          locale={locale}
          onDismiss={() => setWarnings(null)}
        />
      )}
      {roster.decidedElsewhere && (
        <p role="alert" className="text-sm text-danger">
          {tApprovals("gone")}
        </p>
      )}
      {roster.decisionError && (
        <p role="alert" className="text-sm text-danger">
          {t("shiftDecisionError")}
        </p>
      )}
      {activeTab === "grid" ? (
        <RosterGrid
          locale={locale}
          year={roster.year}
          month={roster.month}
          monthLength={roster.monthLength}
          employees={roster.employees}
          assignments={assignments}
          templateCount={roster.templates.length}
          refreshing={roster.refreshing}
          onPreviousMonth={roster.previousMonth}
          onNextMonth={roster.nextMonth}
        />
      ) : (
        <SwapsList
          swaps={swaps}
          decidingId={roster.decidingId}
          onDecide={(id, status) =>
            void roster.decideSwap(id, status).then((state) => {
              if (state) showWarnings(state);
            })
          }
        />
      )}
    </div>
  );
}
