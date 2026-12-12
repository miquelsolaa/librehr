"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
} from "@librehr/ui";
import type { LegalEntityOption } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { LegalEntitiesCard } from "./legal-entities-card";

/** "Add work center" button and form; a location belongs to a legal entity. */
export function CreateLocationDialog({ onCreated }: { onCreated: () => void }) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const tRegions = useTranslations("regions");
  const [actionError, setActionError] = React.useState<
    "actionError" | "legalEntityRequired" | null
  >(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [legalEntities, setLegalEntities] = React.useState<LegalEntityOption[]>(
    [],
  );
  const [legalEntityId, setLegalEntityId] = React.useState("");
  const [legalEntitiesError, setLegalEntitiesError] = React.useState(false);
  const [legalEntitiesLoading, setLegalEntitiesLoading] = React.useState(false);
  const [locName, setLocName] = React.useState("");
  const [city, setCity] = React.useState("");
  const [region, setRegion] = React.useState("CT");
  const [submitting, setSubmitting] = React.useState(false);

  const loadLegalEntities = React.useCallback(async () => {
    setLegalEntitiesLoading(true);
    setLegalEntitiesError(false);
    try {
      setLegalEntities(await apiClient.listLegalEntities());
    } catch {
      setLegalEntities([]);
      setLegalEntitiesError(true);
    } finally {
      setLegalEntitiesLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (createOpen) void loadLegalEntities();
  }, [createOpen, loadLegalEntities]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    if (!legalEntityId) {
      setActionError("legalEntityRequired");
      return;
    }
    setSubmitting(true);
    try {
      await apiClient.createLocation({
        name: locName,
        city,
        region,
        country: "ES",
        timezone: "Europe/Madrid",
        legalEntityId,
      });
      setLocName("");
      setCity("");
      setLegalEntityId("");
      setCreateOpen(false);
      onCreated();
    } catch {
      setActionError("actionError");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={createOpen} onOpenChange={setCreateOpen}>
      <DialogTrigger asChild>
        <Button className="gap-2">
          <Plus className="h-4 w-4" />
          <span>{t("addLocation")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("addLocation")}</DialogTitle>
          <DialogDescription>{t("locationDescription")}</DialogDescription>
        </DialogHeader>

        {!legalEntitiesLoading &&
          !legalEntitiesError &&
          legalEntities.length === 0 && (
            <LegalEntitiesCard
              onCreated={(created) => {
                setLegalEntities((current) => [...current, created]);
                setLegalEntityId(created.id);
              }}
            />
          )}
        <form onSubmit={handleCreate} className="space-y-4">
          {actionError && (
            <p role="alert" className="text-sm text-danger">
              {t(actionError)}
            </p>
          )}
          <div className="space-y-1.5">
            <label
              htmlFor="loc-entity"
              className="text-xs font-medium text-foreground"
            >
              {t("legalEntityLabel")}
            </label>
            <select
              id="loc-entity"
              required
              value={legalEntityId}
              onChange={(e) => setLegalEntityId(e.target.value)}
              disabled={legalEntitiesLoading || legalEntitiesError}
              className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm"
            >
              <option value="">{t("legalEntityPlaceholder")}</option>
              {legalEntities.map((entity) => (
                <option key={entity.id} value={entity.id}>
                  {entity.name}
                </option>
              ))}
            </select>
            {legalEntitiesLoading && <p role="status">{tCommon("loading")}</p>}
            {legalEntitiesError && (
              <div role="alert">
                <p>{t("legalEntitiesLoadError")}</p>
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={() => void loadLegalEntities()}
                >
                  {t("retry")}
                </button>
              </div>
            )}
            {!legalEntitiesLoading &&
              !legalEntitiesError &&
              legalEntities.length === 0 && <p>{t("legalEntitiesEmpty")}</p>}
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="loc-name"
              className="text-xs font-medium text-foreground"
            >
              {t("locationName")}
            </label>
            <Input
              id="loc-name"
              required
              placeholder={t("locationNamePlaceholder")}
              value={locName}
              onChange={(e) => setLocName(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="loc-city"
              className="text-xs font-medium text-foreground"
            >
              {t("city")}
            </label>
            <Input
              id="loc-city"
              required
              placeholder={t("cityPlaceholder")}
              value={city}
              onChange={(e) => setCity(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="loc-region"
              className="text-xs font-medium text-foreground"
            >
              {t("region")}
            </label>
            <select
              id="loc-region"
              className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              {["CT", "MD", "AN", "VC", "PV", "GA", "IB"].map((code) => (
                <option key={code} value={code}>
                  {tRegions(code)} ({code})
                </option>
              ))}
            </select>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateOpen(false)}
            >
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
