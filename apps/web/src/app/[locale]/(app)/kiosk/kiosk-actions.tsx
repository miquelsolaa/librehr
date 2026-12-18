"use client";

import { useTranslations } from "next-intl";
import { Coffee, LogIn, LogOut, Play } from "lucide-react";
import type { KioskClockRequest } from "@librehr/contracts";

type KioskAction = KioskClockRequest["eventType"];

const ACTIONS = [
  {
    eventType: "clock_in",
    label: "kioskActionIn",
    Icon: LogIn,
    className: "bg-success text-background",
  },
  {
    eventType: "break_start",
    label: "kioskActionBreak",
    Icon: Coffee,
    className: "bg-warning text-background",
  },
  {
    eventType: "break_end",
    label: "kioskActionBreakEnd",
    Icon: Play,
    className: "bg-primary text-primary-foreground",
  },
  {
    eventType: "clock_out",
    label: "kioskActionOut",
    Icon: LogOut,
    className: "bg-danger text-background",
  },
] as const;

/**
 * TIM-010 kiosk actions. Every clock action has its own button, so a break
 * taken at the kiosk can also be ended there; the API refuses one that does
 * not fit the employee's current status.
 */
export function KioskActions({
  disabled,
  onAction,
}: {
  disabled: boolean;
  onAction: (eventType: KioskAction) => void;
}) {
  const t = useTranslations("timeTracking");
  return (
    <div className="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-4">
      {ACTIONS.map(({ eventType, label, Icon, className }) => (
        <button
          key={eventType}
          type="button"
          onClick={() => onAction(eventType)}
          disabled={disabled}
          className={`flex h-14 flex-col items-center justify-center rounded-xl font-semibold shadow-md transition hover:opacity-90 active:scale-95 disabled:opacity-40 ${className}`}
        >
          <Icon className="h-5 w-5 mb-0.5" aria-hidden="true" />
          <span className="text-xs">{t(label)}</span>
        </button>
      ))}
    </div>
  );
}
