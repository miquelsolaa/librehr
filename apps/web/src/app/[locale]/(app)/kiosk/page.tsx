"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { AlertCircle, Tablet } from "lucide-react";
import { Button } from "@librehr/ui";
import { getApiClient } from "@/lib/api-client";
import { endExpiredSession } from "@/lib/auth";
import { formatDate, formatDateTime } from "@/lib/format";
import { kioskFailure } from "@/lib/kiosk-failure";
import type { KioskClockResponse } from "@librehr/contracts";
import { KioskActions } from "./kiosk-actions";
import { KIOSK_PIN_MAX, KIOSK_PIN_MIN, KioskPinPad } from "./kiosk-pin-pad";
import { KioskSuccess } from "./kiosk-success";

export default function KioskModePage() {
  const t = useTranslations("timeTracking");
  // The app's language, not the tablet's browser setting.
  const locale = useLocale();
  const router = useRouter();

  const [currentTime, setCurrentTime] = React.useState<string>("");
  const [currentDate, setCurrentDate] = React.useState<string>("");
  const [identifier, setIdentifier] = React.useState("");
  const [pin, setPin] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // The device session ended: the error offers to sign the kiosk in again.
  const [signedOut, setSignedOut] = React.useState(false);
  const [successEvent, setSuccessEvent] =
    React.useState<KioskClockResponse | null>(null);
  const [countdown, setCountdown] = React.useState<number>(0);

  // Live digital clock
  React.useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setCurrentTime(
        formatDateTime(now, locale, {
          dateStyle: undefined,
          timeStyle: undefined,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }),
      );
      setCurrentDate(
        formatDate(now, locale, {
          dateStyle: undefined,
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        }),
      );
    };

    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, [locale]);

  // Auto-reset countdown after successful clock event
  React.useEffect(() => {
    if (!successEvent) return;

    setCountdown(5);
    const interval = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          setSuccessEvent(null);
          setIdentifier("");
          setPin("");
          setError(null);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [successEvent]);

  const clearError = () => {
    setError(null);
    setSignedOut(false);
  };

  const handleKeypadPress = (val: string) => {
    if (loading || successEvent) return;
    clearError();
    if (pin.length < KIOSK_PIN_MAX) {
      setPin((prev) => prev + val);
    }
  };

  const handleBackspace = () => {
    if (loading || successEvent) return;
    clearError();
    setPin((prev) => prev.slice(0, -1));
  };

  const handleClear = () => {
    if (loading || successEvent) return;
    clearError();
    setPin("");
  };

  const handleKioskClock = async (
    eventType: "clock_in" | "clock_out" | "break_start" | "break_end",
  ) => {
    if (!identifier.trim()) {
      setError(t("kioskIdentifier"));
      return;
    }
    if (pin.length < KIOSK_PIN_MIN) {
      setError(t("kioskPinPrompt"));
      return;
    }

    setLoading(true);
    clearError();

    const client = getApiClient();

    try {
      const res = await client.kioskClock({
        identifier: identifier.trim(),
        pin,
        eventType,
      });

      setSuccessEvent(res);
    } catch (err) {
      // Name the real cause: blaming the PIN for a lockout, an offline
      // tablet or a signed-out device only prompts more attempts.
      const failure = kioskFailure(err);
      switch (failure.kind) {
        case "transition":
          // The PIN was right; it stays for the action that fits.
          setError(t(failure.key));
          break;
        case "wrongPin":
          setPin("");
          setError(t("kioskWrongPin"));
          break;
        case "locked":
          setPin("");
          setError(
            failure.retryAfterSeconds === null
              ? t("kioskLockedNoTime")
              : t("kioskLocked", { seconds: failure.retryAfterSeconds }),
          );
          break;
        case "offline":
          setError(t("kioskOffline"));
          break;
        case "signedOut":
          setPin("");
          setSignedOut(true);
          setError(t("kioskSignedOut"));
          break;
        default:
          setError(t("actionFailed"));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col items-center justify-center p-4 sm:p-6 lg:p-8">
      {/* Header with Live Clock */}
      <div className="mb-6 flex w-full flex-col items-center text-center">
        <h1 className="inline-flex items-center gap-2 text-base font-semibold text-foreground">
          <Tablet
            className="h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
          {t("kioskTitle")}
        </h1>
        <div className="mt-2 text-4xl font-extrabold tracking-tight sm:text-5xl">
          {currentTime || "--:--:--"}
        </div>
        <div className="mt-1 text-sm font-medium capitalize text-muted-foreground">
          {currentDate}
        </div>
      </div>

      {/* Main Terminal Card */}
      <div className="w-full max-w-lg rounded-2xl border bg-surface p-6 shadow-xl sm:p-8">
        {successEvent ? (
          <KioskSuccess event={successEvent} countdown={countdown} />
        ) : (
          /* Clock-in Terminal Input & Keypad */
          <div className="space-y-6">
            {error && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1">{error}</span>
                {signedOut && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      endExpiredSession((href) => router.push(href), locale)
                    }
                  >
                    {t("kioskSignInAgain")}
                  </Button>
                )}
              </div>
            )}

            {/* Identifier input */}
            <div>
              <label
                htmlFor="kiosk-id"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-muted-foreground"
              >
                {t("kioskIdentifier")}
              </label>
              <input
                id="kiosk-id"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={t("kioskIdentifierPlaceholder")}
                disabled={loading}
                className="w-full rounded-xl border bg-background px-4 py-3 text-center text-lg font-medium shadow-inner outline-hidden transition focus:border-focus-ring focus:ring-2 focus:ring-focus-ring/30"
                autoComplete="off"
              />
            </div>

            <KioskPinPad
              length={pin.length}
              disabled={loading}
              onDigit={handleKeypadPress}
              onBackspace={handleBackspace}
              onClear={handleClear}
            />

            <KioskActions
              disabled={loading || !identifier || pin.length < KIOSK_PIN_MIN}
              onAction={(eventType) => void handleKioskClock(eventType)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
