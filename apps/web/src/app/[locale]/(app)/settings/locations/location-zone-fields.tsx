"use client";

import { useTranslations } from "next-intl";
import {
  COMMON_TIME_ZONES,
  defaultTimeZoneForRegion,
} from "@librehr/contracts";

/** Autonomous communities offered for a work center. */
export const LOCATION_REGION_CODES = [
  "CT",
  "MD",
  "AN",
  "VC",
  "PV",
  "GA",
  "IB",
  "CN",
] as const;

const SELECT_CLASS =
  "flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring";

/**
 * Region and time zone of a work center (ORG-002). Picking a region resets
 * the zone to that region's default (Canary Islands keep Atlantic time);
 * the zone can then be changed. A zone outside the short list, set through
 * the API, stays selectable so editing never silently replaces it.
 */
export function LocationZoneFields({
  idPrefix,
  region,
  timezone,
  onChange,
}: {
  idPrefix: string;
  region: string;
  timezone: string;
  onChange: (next: { region: string; timezone: string }) => void;
}) {
  const t = useTranslations("settings");
  const tRegions = useTranslations("regions");
  const zones: readonly string[] = COMMON_TIME_ZONES.includes(
    timezone as (typeof COMMON_TIME_ZONES)[number],
  )
    ? COMMON_TIME_ZONES
    : [timezone, ...COMMON_TIME_ZONES];
  const regions: readonly string[] = LOCATION_REGION_CODES.includes(
    region as (typeof LOCATION_REGION_CODES)[number],
  )
    ? LOCATION_REGION_CODES
    : [region, ...LOCATION_REGION_CODES];

  return (
    <>
      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-region`}
          className="text-xs font-medium text-foreground"
        >
          {t("region")}
        </label>
        <select
          id={`${idPrefix}-region`}
          className={SELECT_CLASS}
          value={region}
          onChange={(e) =>
            onChange({
              region: e.target.value,
              timezone: defaultTimeZoneForRegion(e.target.value),
            })
          }
        >
          {regions.map((code) => (
            <option key={code} value={code}>
              {tRegions.has(code) ? `${tRegions(code)} (${code})` : code}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor={`${idPrefix}-timezone`}
          className="text-xs font-medium text-foreground"
        >
          {t("locationTimezone")}
        </label>
        <select
          id={`${idPrefix}-timezone`}
          aria-describedby={`${idPrefix}-timezone-help`}
          className={SELECT_CLASS}
          value={timezone}
          onChange={(e) => onChange({ region, timezone: e.target.value })}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
        <p
          id={`${idPrefix}-timezone-help`}
          className="text-xs text-muted-foreground"
        >
          {t("locationTimezoneHelp")}
        </p>
      </div>
    </>
  );
}
