"use client";

import { useTranslations } from "next-intl";
import { Button, StatusPill, type StatusPillType } from "@librehr/ui";
import { CheckCircle2 } from "lucide-react";
import type { TimeCorrectionItem } from "@librehr/contracts";
import { LoadError } from "@/components/load-error";
import { clockActionLabel } from "@/lib/clock-labels";

function pillOf(status: string): StatusPillType {
  return status === "approved" || status === "rejected" || status === "pending"
    ? status
    : "draft";
}

/** The person's correction requests and their status (TIM-003). */
export function CorrectionsHistory({
  corrections,
  loading,
  loadError,
  locale,
  onRetry,
  more,
}: {
  corrections: readonly TimeCorrectionItem[];
  loading: boolean;
  loadError: boolean;
  locale: string;
  onRetry: () => void;
  /** Older corrections: the API answers one page at a time. */
  more: {
    hasMore: boolean;
    loading: boolean;
    failed: boolean;
    onLoadMore: () => void;
  };
}) {
  const t = useTranslations("timeTracking");
  const tTimeOff = useTranslations("timeOff");

  const eventTypeLabel = (value: string): string => {
    const key = clockActionLabel(value);
    return key ? t(key) : value;
  };

  const statusLabel = (value: string): string => {
    switch (value) {
      case "approved":
        return tTimeOff("statusApproved");
      case "rejected":
        return tTimeOff("statusRejected");
      case "pending":
        return tTimeOff("statusPending");
      default:
        return value;
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4 lg:col-span-2">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <CheckCircle2 className="h-5 w-5 text-primary" />
        <h2 className="text-base font-semibold text-foreground">
          {t("correctionsTitle")}
        </h2>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          {t("loadingCorrections")}
        </div>
      ) : loadError ? (
        <LoadError
          message={t("correctionsLoadError")}
          retryLabel={t("retry")}
          onRetry={onRetry}
        />
      ) : corrections.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          {t("noCorrections")}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs font-semibold uppercase text-muted-foreground">
              <tr>
                <th className="pb-3">{t("colType")}</th>
                <th className="pb-3">{t("proposedTime")}</th>
                <th className="pb-3">{t("colReason")}</th>
                <th className="pb-3">{t("colStatus")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {corrections.map((c) => (
                <tr key={c.id} className="hover:bg-surface">
                  <td className="py-3 font-medium text-foreground">
                    {eventTypeLabel(c.proposedEventType)}
                  </td>
                  <td className="py-3 text-muted-foreground">
                    {new Date(c.proposedOccurredAt).toLocaleString(locale)}
                  </td>
                  <td className="py-3 text-muted-foreground max-w-xs truncate">
                    {c.reason}
                  </td>
                  <td className="py-3">
                    <StatusPill
                      status={pillOf(c.status)}
                      label={statusLabel(c.status)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more.failed && (
        <p role="alert" className="text-sm text-danger">
          {t("correctionsLoadMoreError")}
        </p>
      )}
      {!loading && !loadError && (more.hasMore || more.failed) && (
        <Button
          type="button"
          variant="outline"
          disabled={more.loading}
          onClick={more.onLoadMore}
        >
          {more.failed ? t("retry") : t("loadOlderCorrections")}
        </Button>
      )}
    </div>
  );
}
