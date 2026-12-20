"use client";

import { useState, type FormEvent } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import {
  WORKING_TIME_POLICY_BOUNDS,
  WorkingTimePolicySchema,
  WorkingTimePolicySettingsSchema,
  type WeeklyHoursAveraging,
  type WorkingTimePolicy,
  type WorkingTimePolicySettings,
} from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { problemOf } from "@/lib/problem";

const HOUR_FIELDS = [
  "minimumDailyRestHours",
  "maximumDailyHours",
  "maximumWeeklyHours",
] as const;
type HourField = (typeof HOUR_FIELDS)[number];
const AVERAGING: readonly WeeklyHoursAveraging[] = ["iso_week", "annual"];

type Status = "idle" | "saving" | "saved" | "invalid" | "dailyOverWeekly";
type Draft = Record<HourField, string> & {
  weeklyHoursAveraging: WeeklyHoursAveraging;
};

function toDraft(policy: WorkingTimePolicy): Draft {
  return {
    minimumDailyRestHours: String(policy.minimumDailyRestHours),
    maximumDailyHours: String(policy.maximumDailyHours),
    maximumWeeklyHours: String(policy.maximumWeeklyHours),
    weeklyHoursAveraging: policy.weeklyHoursAveraging,
  };
}

function parseDraft(draft: Draft): WorkingTimePolicy | null {
  const blank = HOUR_FIELDS.some((field) => draft[field].trim() === "");
  if (blank) return null;
  const parsed = WorkingTimePolicySchema.safeParse({
    minimumDailyRestHours: Number(draft.minimumDailyRestHours),
    maximumDailyHours: Number(draft.maximumDailyHours),
    maximumWeeklyHours: Number(draft.maximumWeeklyHours),
    weeklyHoursAveraging: draft.weeklyHoursAveraging,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * TIM-005 policy form. The API is the gate (org.write, no personal access
 * tokens) and validates again; this mirrors its bounds for quick feedback.
 */
export function WorkingTimePolicyForm({
  initial,
  onSaved,
}: {
  initial: WorkingTimePolicySettings;
  onSaved: (settings: WorkingTimePolicySettings) => void;
}) {
  const t = useTranslations("workingTimePolicy");
  const format = useFormatter();
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial.policy));
  const [status, setStatus] = useState<Status | "saveError">("idle");

  function update(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setStatus("idle");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "saving") return;
    const policy = parseDraft(draft);
    if (!policy) return setStatus("invalid");
    if (policy.maximumDailyHours > policy.maximumWeeklyHours) {
      return setStatus("dailyOverWeekly");
    }
    setStatus("saving");
    try {
      onSaved(
        WorkingTimePolicySettingsSchema.parse(
          await apiClient.updateWorkingTimePolicySettings(policy),
        ),
      );
      setStatus("saved");
    } catch (error) {
      const problem = problemOf(error);
      setStatus(
        problem?.code === "INVALID_WORKING_TIME_POLICY"
          ? "dailyOverWeekly"
          : problem?.status === 422
            ? "invalid"
            : "saveError",
      );
    }
  }

  const hours = (value: number) =>
    format.number(value, { maximumFractionDigits: 2 });
  const invalid = status === "invalid" || status === "dailyOverWeekly";

  return (
    <section
      aria-labelledby="working-time-limits"
      className="space-y-4 rounded-card border border-border bg-surface p-5 sm:p-6"
    >
      <h2 id="working-time-limits" className="text-base font-semibold">
        {t("limits")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("warningsOnly")}</p>
      <form
        aria-labelledby="working-time-limits"
        className="space-y-5"
        onSubmit={save}
        noValidate
      >
        <div className="divide-y divide-border border-y border-border">
          {HOUR_FIELDS.map((field) => {
            const id = `working-time-${field}`;
            const bounds = WORKING_TIME_POLICY_BOUNDS[field];
            return (
              <div
                key={field}
                className="grid gap-2 py-3 sm:grid-cols-[1fr_auto] sm:items-center"
              >
                <div>
                  <label htmlFor={id} className="text-sm font-medium">
                    {t(`fields.${field}`)}
                  </label>
                  <p
                    id={`${id}-hint`}
                    className="text-sm text-muted-foreground"
                  >
                    {t("hint", {
                      statutory: hours(initial.defaults[field]),
                      min: hours(bounds.min),
                      max: hours(bounds.max),
                    })}
                  </p>
                </div>
                <input
                  id={id}
                  type="number"
                  inputMode="decimal"
                  min={bounds.min}
                  max={bounds.max}
                  step={0.25}
                  required
                  value={draft[field]}
                  aria-describedby={`${id}-hint`}
                  aria-invalid={invalid}
                  disabled={status === "saving"}
                  onChange={(e) => update({ [field]: e.target.value })}
                  className="min-h-11 w-full rounded-input border border-border bg-background px-3 text-base sm:w-28"
                />
              </div>
            );
          })}
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("averaging")}</legend>
          {AVERAGING.map((value) => (
            <label key={value} className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="weeklyHoursAveraging"
                value={value}
                checked={draft.weeklyHoursAveraging === value}
                disabled={status === "saving"}
                onChange={() => update({ weeklyHoursAveraging: value })}
                className="mt-1 h-4 w-4"
              />
              <span>
                <span className="font-medium">
                  {t(`averagingModes.${value}`)}
                </span>
                <span className="block text-muted-foreground">
                  {t(`averagingHints.${value}`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="text-sm text-muted-foreground">{t("restNote")}</p>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={status === "saving"}>
            {t(status === "saving" ? "saving" : "save")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={status === "saving"}
            onClick={() => update(toDraft(initial.defaults))}
          >
            {t("useDefaults")}
          </Button>
        </div>
        {status === "saved" && (
          <p role="status" className="text-sm">
            {t("saved")}
          </p>
        )}
        {(invalid || status === "saveError") && (
          <p role="alert" className="text-sm text-danger">
            {t(status)}
          </p>
        )}
      </form>
    </section>
  );
}
