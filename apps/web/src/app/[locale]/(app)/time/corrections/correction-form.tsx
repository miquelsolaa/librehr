"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import { Clock } from "lucide-react";
import type { CreateTimeCorrection, DayTimeEvent } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { CLOCK_ACTION_LABEL } from "@/lib/clock-labels";
import { problemOf } from "@/lib/problem";
import { useDayEvents } from "./use-day-events";

type ProposedType = DayTimeEvent["eventType"];

const selectClass =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-hidden focus:ring-2 focus:ring-focus-ring";

/** `YYYY-MM-DDTHH:mm` in the viewer's zone, as a datetime-local input takes. */
function localDateTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * TIM-003 correction request. The person picks the day's punch that is
 * wrong, so the approved correction references and replaces it (an earlier
 * clock-in or a later clock-out then really changes the record), or adds a
 * punch that is missing altogether.
 */
export function CorrectionForm({
  defaultType,
  defaultDateTime,
  onSubmitted,
}: {
  defaultType: ProposedType;
  defaultDateTime: string;
  onSubmitted: () => Promise<void>;
}) {
  const t = useTranslations("timeTracking");
  const [proposedType, setProposedType] = React.useState(defaultType);
  const [proposedTime, setProposedTime] = React.useState(defaultDateTime);
  const [target, setTarget] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const day = proposedTime.slice(0, 10);
  const dayEvents = useDayEvents(day);
  const events = dayEvents.kind === "ready" ? dayEvents.events : [];

  // A punch of another day cannot be the one corrected.
  React.useEffect(() => {
    if (target && !events.some((event) => event.id === target)) setTarget("");
  }, [events, target]);

  const timeOf = (iso: string) => localDateTime(iso).slice(11);
  const optionLabel = (event: DayTimeEvent) => {
    const values = {
      action: t(CLOCK_ACTION_LABEL[event.eventType]),
      time: timeOf(event.occurredAt),
    };
    return event.corrected
      ? t("correctionEventCorrected", values)
      : t("correctionEventOption", values);
  };

  const chooseTarget = (id: string) => {
    setTarget(id);
    const event = events.find((item) => item.id === id);
    if (!event) return;
    setProposedType(event.eventType);
    setProposedTime(localDateTime(event.occurredAt));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!getStoredSession()) return;
    setSubmitting(true);
    try {
      const body: CreateTimeCorrection = {
        proposedEventType: proposedType,
        proposedOccurredAt: new Date(proposedTime).toISOString(),
        reason,
        ...(target ? { refEventId: target } : {}),
      };
      await getApiClient().createTimeCorrection(body);
      setReason("");
      setTarget("");
      await onSubmitted();
    } catch (err) {
      // TIM-003: a correction can only record a time that has passed.
      setError(
        t(
          problemOf(err)?.code === "CORRECTION_IN_FUTURE"
            ? "correctionInFuture"
            : "correctionFailed",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <Clock className="h-5 w-5 text-primary" />
        <h2 className="text-base font-semibold text-foreground">
          {t("proposeCorrection")}
        </h2>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md bg-danger/10 p-3 text-xs text-danger"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4 text-sm"
      >
        <div>
          <label
            htmlFor="correction-time"
            className="block font-medium text-foreground mb-1"
          >
            {t("proposedTime")}
          </label>
          <Input
            id="correction-time"
            type="datetime-local"
            value={proposedTime}
            onChange={(e) => setProposedTime(e.target.value)}
            required
          />
        </div>

        <div>
          <label
            htmlFor="correction-target"
            className="block font-medium text-foreground mb-1"
          >
            {t("correctionTarget")}
          </label>
          <select
            id="correction-target"
            value={target}
            onChange={(e) => chooseTarget(e.target.value)}
            aria-describedby="correction-target-hint"
            disabled={dayEvents.kind === "loading"}
            className={selectClass}
          >
            <option value="">{t("correctionAddMissing")}</option>
            {events.map((event) => (
              <option key={event.id} value={event.id}>
                {optionLabel(event)}
              </option>
            ))}
          </select>
          <p
            id="correction-target-hint"
            aria-live="polite"
            className="mt-1 text-xs text-muted-foreground"
          >
            {dayEvents.kind === "loading"
              ? t("correctionLoadingEvents")
              : dayEvents.kind === "error"
                ? t("correctionEventsLoadError")
                : events.length === 0
                  ? t("correctionNoEvents")
                  : t("correctionTargetHint")}
          </p>
        </div>

        <div>
          <label
            htmlFor="correction-type"
            className="block font-medium text-foreground mb-1"
          >
            {t("eventType")}
          </label>
          <select
            id="correction-type"
            value={proposedType}
            onChange={(e) => setProposedType(e.target.value as ProposedType)}
            className={selectClass}
          >
            <option value="clock_in">{t("clockIn")}</option>
            <option value="clock_out">{t("clockOut")}</option>
            <option value="break_start">{t("startBreak")}</option>
            <option value="break_end">{t("endBreak")}</option>
          </select>
        </div>

        <div>
          <label
            htmlFor="correction-reason"
            className="block font-medium text-foreground mb-1"
          >
            {t("correctionReason")}
          </label>
          <textarea
            id="correction-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            rows={3}
            placeholder={t("correctionReasonPlaceholder")}
            className="w-full rounded-md border border-border bg-background p-2.5 text-sm text-foreground focus:outline-hidden focus:ring-2 focus:ring-focus-ring"
          />
        </div>

        <Button
          type="submit"
          variant="default"
          disabled={submitting}
          className="w-full"
        >
          {submitting ? t("submitting") : t("submitCorrection")}
        </Button>
      </form>
    </div>
  );
}
