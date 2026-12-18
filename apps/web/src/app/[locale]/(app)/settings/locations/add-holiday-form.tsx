"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { Button, Input } from "@librehr/ui";
import { apiClient } from "@/lib/api-client";

/** Adds a local or company holiday to one work center's year. */
export function AddHolidayForm({
  locationId,
  year,
  setActionError,
  onAdded,
}: {
  locationId: string;
  year: number;
  setActionError: (failed: boolean) => void;
  onAdded: () => void;
}) {
  const t = useTranslations("settings");
  const [newDate, setNewDate] = React.useState("");
  const [newName, setNewName] = React.useState("");
  const [newScope, setNewScope] = React.useState<"local" | "company">("local");
  const [addingHoliday, setAddingHoliday] = React.useState(false);
  // Several work centers can be open at once: ids must stay unique.
  const id = React.useId();

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDate || !newName) return;
    setActionError(false);
    try {
      setAddingHoliday(true);
      await apiClient.createHoliday({
        locationId,
        year,
        date: newDate,
        name: newName,
        scope: newScope,
      });
      setNewDate("");
      setNewName("");
      onAdded();
    } catch {
      setActionError(true);
    } finally {
      setAddingHoliday(false);
    }
  };

  return (
    <form
      onSubmit={handleAddHoliday}
      aria-labelledby={`${id}-title`}
      className="rounded-lg border border-border p-3 space-y-3 bg-surface/50"
    >
      <h4 id={`${id}-title`} className="text-xs font-semibold text-foreground">
        {t("addCustomHoliday")}
      </h4>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div>
          <label htmlFor={`${id}-date`} className="sr-only">
            {t("holidayDate")}
          </label>
          <Input
            id={`${id}-date`}
            type="date"
            required
            value={newDate}
            onChange={(e) => setNewDate(e.target.value)}
            className="text-xs h-8"
          />
        </div>
        <div>
          <label htmlFor={`${id}-name`} className="sr-only">
            {t("holidayName")}
          </label>
          <Input
            id={`${id}-name`}
            required
            placeholder={t("holidayName")}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="text-xs h-8"
          />
        </div>
        <div className="flex gap-2">
          <label htmlFor={`${id}-scope`} className="sr-only">
            {t("holidayScope")}
          </label>
          <select
            id={`${id}-scope`}
            value={newScope}
            onChange={(e) => setNewScope(e.target.value as "local" | "company")}
            className="flex-1 rounded-input border border-border bg-background px-2 text-xs text-foreground"
          >
            <option value="local">{t("scopeLocal")}</option>
            <option value="company">{t("scopeCompany")}</option>
          </select>
          <Button
            type="submit"
            size="sm"
            disabled={addingHoliday}
            className="h-8 text-xs"
            aria-label={t("addCustomHoliday")}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </form>
  );
}
