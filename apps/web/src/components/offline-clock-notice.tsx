"use client";

import { CloudOff, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import { useClockStatus } from "@/components/clock-status-provider";

/**
 * Says that clock actions are waiting on this device (TIM-001), so nobody
 * mistakes a queued punch for one the employer already has.
 */
export function OfflineClockNotice({ compact = false }: { compact?: boolean }) {
  const t = useTranslations("timeTracking");
  const { queued, sync, refresh } = useClockStatus();
  if (queued.length === 0) return null;

  const count = queued.length;
  const message =
    sync === null
      ? t("offlineSyncing", { count })
      : sync === "refused"
        ? t("offlineRefused", { count })
        : t("offlinePending", { count });

  if (compact) {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs font-medium text-foreground"
      >
        <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
        {t("offlineBadge", { count })}
      </span>
    );
  }

  return (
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
  );
}
