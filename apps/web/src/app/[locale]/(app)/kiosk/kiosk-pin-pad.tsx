"use client";

import { useTranslations } from "next-intl";
import { Delete } from "lucide-react";

/** Longest PIN the API accepts (KioskClockRequestSchema: 4 to 8 digits). */
export const KIOSK_PIN_MAX = 8;
export const KIOSK_PIN_MIN = 4;

/**
 * TIM-010: the PIN display and the touch keypad. One dot per entered digit
 * (at least four places), and a spoken count instead of the digits.
 */
export function KioskPinPad({
  length,
  disabled,
  onDigit,
  onBackspace,
  onClear,
}: {
  length: number;
  disabled: boolean;
  onDigit: (digit: string) => void;
  onBackspace: () => void;
  onClear: () => void;
}) {
  const t = useTranslations("timeTracking");
  const places = Math.max(KIOSK_PIN_MIN, length);
  const digitClass =
    "flex h-14 items-center justify-center rounded-xl border bg-background text-2xl font-bold shadow-xs transition active:scale-95 active:bg-surface hover:bg-accent";

  return (
    <>
      <div role="group" aria-labelledby="kiosk-pin-label">
        <p
          id="kiosk-pin-label"
          className="mb-1.5 block text-center text-xs font-semibold uppercase tracking-wider text-muted-foreground"
        >
          {t("kioskPin")}
        </p>
        <div className="flex h-12 items-center justify-center gap-3 rounded-xl border bg-surface px-4">
          {Array.from({ length: places }).map((_, i) => (
            <div
              key={i}
              aria-hidden="true"
              className={`h-4 w-4 rounded-full transition-all duration-150 ${
                i < length
                  ? "scale-110 bg-primary"
                  : "border-2 border-muted-foreground/30 bg-background"
              }`}
            />
          ))}
          <span className="sr-only" aria-live="polite" aria-atomic="true">
            {t("kioskPinEntered", { count: length })}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
          <button
            key={digit}
            type="button"
            onClick={() => onDigit(digit)}
            disabled={disabled}
            className={digitClass}
          >
            {digit}
          </button>
        ))}
        <button
          type="button"
          onClick={onClear}
          disabled={disabled || length === 0}
          className="flex h-14 items-center justify-center rounded-xl border bg-surface text-sm font-semibold transition active:scale-95 disabled:opacity-40"
        >
          {t("kioskClear")}
        </button>
        <button
          type="button"
          onClick={() => onDigit("0")}
          disabled={disabled}
          className={digitClass}
        >
          0
        </button>
        <button
          type="button"
          onClick={onBackspace}
          aria-label={t("kioskBackspace")}
          disabled={disabled || length === 0}
          className="flex h-14 items-center justify-center rounded-xl border bg-surface text-muted-foreground transition active:scale-95 disabled:opacity-40 hover:text-foreground"
        >
          <Delete className="h-6 w-6" aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
