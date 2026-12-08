"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Input } from "@librehr/ui";
import { WorkingWeekSchema, type WorkingWeek } from "@librehr/contracts";
import { apiUrl, getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";

type SaveStatus = "idle" | "saving" | "saved" | "invalid" | "error";

/** ISO weekday order (1 = Monday) with the matching schedule-settings key. */
const WEEKDAYS = [
  { weekday: 1, key: "monday" },
  { weekday: 2, key: "tuesday" },
  { weekday: 3, key: "wednesday" },
  { weekday: 4, key: "thursday" },
  { weekday: 5, key: "friday" },
  { weekday: 6, key: "saturday" },
  { weekday: 7, key: "sunday" },
] as const;

/**
 * ORG-001: the organization working-week template, editable by administrators.
 * It only prefills new work schedules; the API is the gate (org.write, no
 * personal access tokens) and this form is shown only to admins.
 */
export function OrganizationWorkingWeekForm() {
  const t = useTranslations("settings");
  const tDays = useTranslations("scheduleSettings");
  const [canEdit, setCanEdit] = React.useState(false);
  const [hours, setHours] = React.useState<Record<number, string>>({});
  const [status, setStatus] = React.useState<SaveStatus>("idle");

  React.useEffect(() => {
    if (getStoredSession()?.role !== "admin") return;
    setCanEdit(true);
    getApiClient()
      .getOrganization()
      .then((org) => {
        const stored = org.workingWeek ?? [];
        setHours(
          Object.fromEntries(
            stored.map((day) => [day.weekday, String(day.hours)]),
          ),
        );
      })
      .catch(() => setStatus("error"));
  }, []);

  if (!canEdit) return null;

  function buildWeek(): WorkingWeek | null {
    const week = WEEKDAYS.map(({ weekday }) => {
      const raw = (hours[weekday] ?? "").trim();
      return { weekday, hours: raw === "" ? Number.NaN : Number(raw) };
    });
    const parsed = WorkingWeekSchema.safeParse(week);
    return parsed.success ? parsed.data : null;
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const week = buildWeek();
    if (!week) {
      setStatus("invalid");
      return;
    }
    setStatus("saving");
    try {
      const res = await fetch(apiUrl("/v1/org"), {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workingWeek: week }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  }

  return (
    <section
      aria-labelledby="working-week-title"
      className="rounded-card border border-border bg-surface p-5 space-y-3"
    >
      <h2 id="working-week-title" className="text-base font-semibold">
        {t("workingWeekTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t("workingWeekDescription")}
      </p>
      <form onSubmit={save} className="space-y-3">
        <ul className="divide-y divide-border">
          {WEEKDAYS.map(({ weekday, key }) => (
            <li
              key={weekday}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <label htmlFor={`working-week-${weekday}`} className="text-sm">
                {tDays(key)}
              </label>
              <Input
                id={`working-week-${weekday}`}
                type="number"
                inputMode="decimal"
                step={0.25}
                min={0}
                max={24}
                aria-label={t("workingWeekHoursLabel", { day: tDays(key) })}
                aria-invalid={status === "invalid" && buildWeek() === null}
                className="w-28"
                value={hours[weekday] ?? ""}
                onChange={(e) => {
                  setHours((prev) => ({
                    ...prev,
                    [weekday]: e.target.value,
                  }));
                  setStatus("idle");
                }}
              />
            </li>
          ))}
        </ul>
        <button
          type="submit"
          disabled={status === "saving"}
          className="min-h-11 rounded-input bg-primary px-4 text-sm text-primary-foreground"
        >
          {t("workingWeekSave")}
        </button>
      </form>
      {status === "saved" && (
        <p role="status" className="text-sm">
          {t("workingWeekSaved")}
        </p>
      )}
      {status === "invalid" && (
        <p role="alert" className="text-sm text-destructive">
          {t("workingWeekInvalid")}
        </p>
      )}
      {status === "error" && (
        <p role="alert" className="text-sm text-destructive">
          {t("workingWeekError")}
        </p>
      )}
    </section>
  );
}
