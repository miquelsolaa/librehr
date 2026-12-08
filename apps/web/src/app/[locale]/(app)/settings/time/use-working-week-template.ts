import * as React from "react";
import type { WorkingWeek } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/**
 * ORG-001: the organization's working-week template, read for the work
 * schedule form. Returns the template as hour strings, Monday first, or null
 * when the organization has none or it cannot be read; the form then starts
 * empty, as before. Empty hour fields are prefilled once, so a value typed
 * before the template arrives is kept. The template is a default only: the
 * saved assignment stays explicit (D-26).
 */
export function useWorkingWeekPrefill(
  setHours: React.Dispatch<React.SetStateAction<string[]>>,
): string[] | null {
  const [template, setTemplate] = React.useState<string[] | null>(null);
  const prefilled = React.useRef(false);

  React.useEffect(() => {
    let active = true;
    apiClient
      .getOrganization()
      .then((org) => {
        if (active) setTemplate(toHourStrings(org.workingWeek));
      })
      .catch(() => {
        if (active) setTemplate(null);
      });
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (!template || prefilled.current) return;
    prefilled.current = true;
    setHours((current) =>
      current.map((item, index) =>
        item === "" ? (template[index] ?? "") : item,
      ),
    );
  }, [template, setHours]);

  return template;
}

export function toHourStrings(
  week: WorkingWeek | null | undefined,
): string[] | null {
  if (!week) return null;
  const hours = Array.from({ length: 7 }, () => "");
  for (const day of week) hours[day.weekday - 1] = String(day.hours);
  return hours;
}
