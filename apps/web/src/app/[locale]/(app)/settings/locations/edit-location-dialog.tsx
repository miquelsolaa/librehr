"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@librehr/ui";
import type { Location, UpdateLocationRequest } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { LocationZoneFields } from "./location-zone-fields";

/**
 * ORG-002: corrects a work center's name, city, region or time zone. Only
 * the fields that changed are sent, so the audit trail names just those.
 */
export function EditLocationDialog({
  location,
  onClose,
  onSaved,
}: {
  location: Location | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [name, setName] = React.useState("");
  const [city, setCity] = React.useState("");
  const [zone, setZone] = React.useState({ region: "", timezone: "" });
  const [error, setError] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (!location) return;
    setName(location.name);
    setCity(location.city);
    setZone({ region: location.region, timezone: location.timezone });
    setError(false);
  }, [location]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!location) return;
    const changes: UpdateLocationRequest = {
      ...(name.trim() !== location.name ? { name: name.trim() } : {}),
      ...(city.trim() !== location.city ? { city: city.trim() } : {}),
      ...(zone.region !== location.region ? { region: zone.region } : {}),
      ...(zone.timezone !== location.timezone
        ? { timezone: zone.timezone }
        : {}),
    };
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    setError(false);
    setSubmitting(true);
    try {
      await apiClient.updateLocation(location.id, changes);
      onSaved();
      onClose();
    } catch {
      setError(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={location !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("editLocation")}</DialogTitle>
          <DialogDescription>{t("editLocationDescription")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <p role="alert" className="text-sm text-danger">
              {t("actionError")}
            </p>
          )}
          <div className="space-y-1.5">
            <label
              htmlFor="edit-loc-name"
              className="text-xs font-medium text-foreground"
            >
              {t("locationName")}
            </label>
            <Input
              id="edit-loc-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="edit-loc-city"
              className="text-xs font-medium text-foreground"
            >
              {t("city")}
            </label>
            <Input
              id="edit-loc-city"
              required
              value={city}
              onChange={(e) => setCity(e.target.value)}
            />
          </div>
          <LocationZoneFields
            idPrefix="edit-loc"
            region={zone.region}
            timezone={zone.timezone}
            onChange={setZone}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? tCommon("loading") : tCommon("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
