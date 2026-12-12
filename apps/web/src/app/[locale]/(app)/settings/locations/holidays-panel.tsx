"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Sparkles, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@librehr/ui";
import type { Holiday, Location } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { formatCalendarDate } from "@/lib/format";
import { AddHolidayForm } from "./add-holiday-form";

/**
 * Holiday calendar of one work center (LEA-003). Stays mounted and opens
 * when `holidayLoc` is set, so the chosen year survives closing it.
 */
export function HolidaysPanel({
  holidayLoc,
  locale,
  onClose,
}: {
  holidayLoc: Location | null;
  locale: string;
  onClose: () => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [holidayError, setHolidayError] = React.useState(false);
  const [holidayActionError, setHolidayActionError] = React.useState(false);
  const [selectedYear, setSelectedYear] = React.useState(2026);
  const [holidays, setHolidays] = React.useState<Holiday[]>([]);
  const [holidaysLoading, setHolidaysLoading] = React.useState(false);
  const [seeding, setSeeding] = React.useState(false);
  const [pendingHolidayDelete, setPendingHolidayDelete] =
    React.useState<Holiday | null>(null);
  const [deletingHoliday, setDeletingHoliday] = React.useState(false);

  const loadHolidays = React.useCallback(
    async (locId: string, year: number) => {
      try {
        setHolidaysLoading(true);
        setHolidayError(false);
        setHolidays([]);
        const res = await apiClient.listHolidays({ locationId: locId, year });
        setHolidays(res);
      } catch {
        setHolidays([]);
        setHolidayError(true);
      } finally {
        setHolidaysLoading(false);
      }
    },
    [],
  );

  // Opening the calendar of a work center loads the year last looked at.
  const yearRef = React.useRef(selectedYear);
  yearRef.current = selectedYear;
  React.useEffect(() => {
    if (!holidayLoc) return;
    setHolidayActionError(false);
    void loadHolidays(holidayLoc.id, yearRef.current);
  }, [holidayLoc, loadHolidays]);

  const handleYearChange = (year: number) => {
    setSelectedYear(year);
    if (holidayLoc) {
      loadHolidays(holidayLoc.id, year);
    }
  };

  const handleSeedHolidays = async () => {
    if (!holidayLoc) return;
    setHolidayActionError(false);
    try {
      setSeeding(true);
      const res = await apiClient.seedStatutoryHolidays({
        locationId: holidayLoc.id,
        year: selectedYear,
        region: holidayLoc.region,
        city: holidayLoc.city,
      });
      setHolidays(res);
    } catch {
      setHolidayActionError(true);
    } finally {
      setSeeding(false);
    }
  };

  const handleDeleteHoliday = async () => {
    if (!holidayLoc || !pendingHolidayDelete || deletingHoliday) return;
    setHolidayActionError(false);
    setDeletingHoliday(true);
    try {
      await apiClient.deleteHoliday(pendingHolidayDelete.id);
      loadHolidays(holidayLoc.id, selectedYear);
    } catch {
      setHolidayActionError(true);
    } finally {
      setDeletingHoliday(false);
    }
  };

  // A holiday's scope is a category, not a state, so it reads as plain text.
  const scopeLabel = (scope: string) =>
    scope === "national"
      ? t("scopeNational")
      : scope === "regional"
        ? t("scopeRegional")
        : scope === "local"
          ? t("scopeLocal")
          : t("scopeCompany");

  return (
    <>
      <Dialog
        open={Boolean(holidayLoc)}
        onOpenChange={(open) => !open && onClose()}
      >
        <DialogContent size="panel" className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t("holidaysForLocation", { location: holidayLoc?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>{t("holidaysDescription")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-4 pt-2">
            {/* Year selector & Auto-seed action */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-surface p-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-muted-foreground">
                  {t("holidayYear")}:
                </span>
                {[2025, 2026, 2027].map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => handleYearChange(y)}
                    aria-pressed={selectedYear === y}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      selectedYear === y
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "bg-surface text-muted-foreground hover:bg-accent"
                    }`}
                  >
                    {y}
                  </button>
                ))}
              </div>

              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 text-xs"
                disabled={seeding}
                onClick={handleSeedHolidays}
              >
                <Sparkles className="h-3.5 w-3.5 text-warning" />
                <span>
                  {seeding ? tCommon("loading") : t("seedOfficialHolidays")}
                </span>
              </Button>
            </div>

            {holidayActionError && (
              <p role="alert" className="text-sm text-danger">
                {t("actionError")}
              </p>
            )}
            {/* List of holidays */}
            <div className="rounded-card border border-border bg-surface divide-y divide-border">
              {holidaysLoading ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  {tCommon("loading")}
                </div>
              ) : holidayError ? (
                <div role="alert" className="space-y-3 p-6 text-center text-sm">
                  <p>{t("holidayLoadError")}</p>
                  <Button
                    variant="outline"
                    onClick={() =>
                      holidayLoc &&
                      void loadHolidays(holidayLoc.id, selectedYear)
                    }
                  >
                    {t("retry")}
                  </Button>
                </div>
              ) : holidays.length === 0 ? (
                <div className="p-6 text-center text-xs text-muted-foreground">
                  {t("noHolidays")}
                </div>
              ) : (
                holidays.map((h) => (
                  <div
                    key={h.id}
                    className="grid grid-cols-[4rem_minmax(0,1fr)_auto] items-center gap-x-3 py-1 pl-3 pr-1 text-sm sm:grid-cols-[4rem_minmax(0,1fr)_auto_auto]"
                  >
                    <time
                      dateTime={h.date}
                      className="tabular-nums text-muted-foreground"
                    >
                      {formatCalendarDate(h.date, locale, {
                        dateStyle: undefined,
                        day: "numeric",
                        month: "short",
                      })}
                    </time>
                    <span className="min-w-0 font-medium text-foreground">
                      {h.name}
                      <span className="block text-xs font-normal text-muted-foreground sm:hidden">
                        {scopeLabel(h.scope)}
                      </span>
                    </span>
                    <span className="hidden text-xs text-muted-foreground sm:inline">
                      {scopeLabel(h.scope)}
                    </span>
                    <button
                      type="button"
                      disabled={deletingHoliday}
                      onClick={() => setPendingHolidayDelete(h)}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-input text-muted-foreground transition-colors hover:bg-danger/10 hover:text-danger focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
                      aria-label={`${tCommon("delete")}: ${h.name}`}
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {holidayLoc && (
              <AddHolidayForm
                locationId={holidayLoc.id}
                year={selectedYear}
                setActionError={setHolidayActionError}
                onAdded={() => void loadHolidays(holidayLoc.id, selectedYear)}
              />
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onClose()}>
              {tCommon("close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={pendingHolidayDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingHolidayDelete(null);
        }}
        title={t("deleteHolidayTitle")}
        description={t("deleteHolidayDescription", {
          name: pendingHolidayDelete?.name ?? "",
          date: pendingHolidayDelete
            ? formatCalendarDate(pendingHolidayDelete.date, locale)
            : "",
        })}
        confirmText={tCommon("delete")}
        cancelText={tCommon("cancel")}
        isLoading={deletingHoliday}
        onConfirm={handleDeleteHoliday}
      />
    </>
  );
}
