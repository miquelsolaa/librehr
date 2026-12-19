"use client";

import { useTranslations } from "next-intl";
import { CalendarDays, MapPin, Pencil } from "lucide-react";
import { Button } from "@librehr/ui";
import type { Location } from "@librehr/contracts";

/** Work centers with the entry to each one's holiday calendar. */
export function LocationsList({
  locations,
  loading,
  loadError,
  onRetry,
  onManageHolidays,
  onEdit,
}: {
  locations: Location[];
  loading: boolean;
  loadError: boolean;
  onRetry: () => void;
  onManageHolidays: (location: Location) => void;
  onEdit: (location: Location) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");

  return (
    <div className="rounded-card border border-border bg-surface divide-y divide-border">
      {loading ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {tCommon("loading")}
        </div>
      ) : loadError ? (
        <div role="alert" className="space-y-3 p-8 text-center text-sm">
          <p>{t("loadError")}</p>
          <Button variant="outline" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : locations.length === 0 ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {t("locationsEmpty")}
        </div>
      ) : (
        locations.map((loc) => (
          <div
            key={loc.id}
            className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-input bg-primary/10 text-primary">
                <MapPin className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  {loc.name}
                </h3>
                <span className="text-xs text-muted-foreground">
                  {loc.city}, {loc.region} ({loc.country}) &middot;{" "}
                  {loc.timezone}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                aria-label={t("editLocationFor", { location: loc.name })}
                onClick={() => onEdit(loc)}
              >
                <Pencil className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>{t("editLocation")}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={() => onManageHolidays(loc)}
              >
                <CalendarDays className="h-4 w-4 text-primary" />
                <span>{t("manageHolidays")}</span>
              </Button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
