"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CloudOff, RefreshCw } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Button, ConfirmDialog } from "@librehr/ui";
import { useClockStatus } from "@/components/clock-status-provider";
import type { QueuedClockEvent } from "@/lib/offline-clock-queue";
import { formatDateTime, localIsoDate } from "@/lib/format";

const ACTION_LABEL = {
  clock_in: "clockIn",
  clock_out: "clockOut",
  break_start: "startBreak",
  break_end: "endBreak",
} as const;

/** The corrections form, prefilled with the punch's own local time and type. */
function correctionHref(locale: string, event: QueuedClockEvent): string {
  const at = new Date(event.occurredAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const query = new URLSearchParams({
    date: localIsoDate(at),
    time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
    type: event.eventType,
  });
  return `/${locale}/time/corrections?${query.toString()}`;
}

/**
 * Says that clock actions are waiting on this device (TIM-001), so nobody
 * mistakes a queued punch for one the employer already has, and lists the
 * ones the API refused for good so each is discarded or corrected by its
 * owner, never dropped silently (TIM-003).
 */
export function OfflineClockNotice({ compact = false }: { compact?: boolean }) {
  const t = useTranslations("timeTracking");
  const locale = useLocale();
  const { queued, sync, refresh, notRecorded, discard } = useClockStatus();
  const [pendingDiscard, setPendingDiscard] =
    React.useState<QueuedClockEvent | null>(null);
  const [discarding, setDiscarding] = React.useState(false);
  const [discardError, setDiscardError] = React.useState(false);
  if (queued.length === 0 && notRecorded.length === 0) return null;

  const count = queued.length;
  const message =
    sync === null
      ? t("offlineSyncing", { count })
      : sync === "refused"
        ? t("offlineRefused", { count })
        : t("offlinePending", { count });

  if (compact) {
    const badge =
      "inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs font-medium text-foreground";
    return (
      <>
        {count > 0 && (
          <span role="status" className={badge}>
            <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
            {t("offlineBadge", { count })}
          </span>
        )}
        {notRecorded.length > 0 && (
          <Link
            href={`/${locale}/time`}
            className={`${badge} underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring`}
          >
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            {t("offlineNotRecordedBadge", { count: notRecorded.length })}
          </Link>
        )}
      </>
    );
  }

  const describe = (event: QueuedClockEvent) => ({
    action: t(ACTION_LABEL[event.eventType]),
    time: formatDateTime(event.occurredAt, locale),
  });

  const confirmDiscard = async () => {
    if (!pendingDiscard || discarding) return;
    setDiscarding(true);
    setDiscardError(false);
    try {
      await discard(pendingDiscard.id);
    } catch {
      setDiscardError(true);
    } finally {
      setDiscarding(false);
    }
  };

  return (
    <div className="space-y-2">
      {count > 0 && (
        <div
          role={sync === "refused" ? "alert" : "status"}
          className="flex flex-wrap items-center gap-2 rounded-input border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
        >
          <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{message}</span>
          {sync === "refused" && (
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {notRecorded.length > 0 && (
        <div role="alert">
          <ul className="space-y-2">
            {notRecorded.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-center gap-2 rounded-input border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-foreground"
              >
                <AlertTriangle
                  className="h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 basis-48">
                  {t("offlineNotRecorded", describe(event))}
                </span>
                <Button asChild variant="outline" size="sm">
                  <Link href={correctionHref(locale, event)}>
                    {t("offlineRequestCorrection")}
                  </Link>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={discarding}
                  onClick={() => setPendingDiscard(event)}
                >
                  {t("offlineDiscard")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {discardError && (
        <p role="alert" className="text-xs text-danger">
          {t("offlineDiscardError")}
        </p>
      )}
      <ConfirmDialog
        open={pendingDiscard !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDiscard(null);
        }}
        title={t("offlineDiscardTitle")}
        description={
          pendingDiscard
            ? t("offlineDiscardDescription", describe(pendingDiscard))
            : ""
        }
        confirmText={t("offlineDiscard")}
        isLoading={discarding}
        onConfirm={confirmDiscard}
      />
    </div>
  );
}
