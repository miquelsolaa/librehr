"use client";

import { useLocale, useTranslations } from "next-intl";
import { CheckCircle2 } from "lucide-react";
import type { KioskClockResponse } from "@librehr/contracts";
import { formatDateTime } from "@/lib/format";
import { CLOCK_STATUS_LABEL, clockActionLabel } from "@/lib/clock-labels";

/**
 * Confirmation after a kiosk punch (TIM-010): who, which action was
 * recorded, when, and the status it leaves them in, so a wrong button is
 * noticed at the terminal and not weeks later on the time record.
 */
export function KioskSuccess({
  event,
  countdown,
}: {
  event: KioskClockResponse;
  countdown: number;
}) {
  const t = useTranslations("timeTracking");
  const locale = useLocale();
  const action = clockActionLabel(event.eventType);
  return (
    <div
      role="status"
      className="flex flex-col items-center justify-center py-8 text-center animate-in fade-in zoom-in-95 duration-200"
    >
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-success/10 text-success">
        <CheckCircle2 className="h-10 w-10" aria-hidden="true" />
      </div>
      <h2 className="mt-4 text-2xl font-semibold tracking-tight text-foreground">
        {t("kioskClockSuccess", { name: event.employeeName })}
      </h2>
      {action && (
        <p className="mt-2 text-base font-medium text-foreground">
          {t("kioskRecordedAction", { action: t(action) })}
        </p>
      )}
      <p className="mt-1 text-sm text-muted-foreground">
        {formatDateTime(event.occurredAt, locale, {
          dateStyle: undefined,
          timeStyle: undefined,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })}
      </p>
      <p className="mt-1 text-sm text-foreground">
        {t("kioskNewStatus", {
          status: t(CLOCK_STATUS_LABEL[event.newStatus]),
        })}
      </p>
      <div className="mt-6 rounded-lg bg-surface px-4 py-2 text-xs font-medium text-muted-foreground">
        {t("kioskResetting", { seconds: countdown })}
      </div>
    </div>
  );
}
