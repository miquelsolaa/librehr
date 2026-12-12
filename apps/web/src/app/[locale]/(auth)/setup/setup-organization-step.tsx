"use client";

// Wizard step 2: legal entity, first location and time zone.
import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button, Input } from "@librehr/ui";
import {
  TIME_ZONES,
  type SetupFieldUpdater,
  type SetupFormData,
} from "./setup-types";

export function SetupOrganizationStep({
  formData,
  updateField,
  onBack,
  onSubmit,
}: {
  formData: SetupFormData;
  updateField: SetupFieldUpdater;
  onBack: () => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("setup");
  const tCommon = useTranslations("common");
  const tRegions = useTranslations("regions");
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label
          htmlFor="legal-name"
          className="text-xs font-medium text-foreground"
        >
          {t("legalEntityName")}
        </label>
        <Input
          id="legal-name"
          required
          placeholder={t("legalEntityNamePlaceholder")}
          value={formData.legalEntityName}
          onChange={(e) => updateField("legalEntityName", e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="legal-cif"
          className="text-xs font-medium text-foreground"
        >
          {t("legalEntityCif")}
        </label>
        <Input
          id="legal-cif"
          required
          placeholder="B12345678"
          value={formData.legalEntityCif}
          onChange={(e) => updateField("legalEntityCif", e.target.value)}
        />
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
          value={formData.locationName}
          onChange={(e) => updateField("locationName", e.target.value)}
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label
            htmlFor="loc-city"
            className="text-xs font-medium text-foreground"
          >
            {t("locationCity")}
          </label>
          <Input
            id="loc-city"
            required
            placeholder="Barcelona"
            value={formData.locationCity}
            onChange={(e) => updateField("locationCity", e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="loc-region"
            className="text-xs font-medium text-foreground"
          >
            {t("locationRegion")}
          </label>
          <select
            id="loc-region"
            className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
            value={formData.locationRegion}
            onChange={(e) => updateField("locationRegion", e.target.value)}
          >
            {["CT", "MD", "AN", "VC", "PV"].map((code) => (
              <option key={code} value={code}>
                {tRegions(code)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="org-timezone"
          className="text-xs font-medium text-foreground"
        >
          {t("timezone")}
        </label>
        <select
          id="org-timezone"
          aria-describedby="org-timezone-help"
          className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          value={formData.timezone}
          onChange={(e) => updateField("timezone", e.target.value)}
        >
          {TIME_ZONES.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
        </select>
        <p id="org-timezone-help" className="text-xs text-muted-foreground">
          {t("timezoneHelp")}
        </p>
      </div>

      <div className="pt-4 flex justify-between">
        <Button
          type="button"
          variant="outline"
          onClick={() => onBack()}
          className="gap-2"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{tCommon("back")}</span>
        </Button>
        <Button type="submit" className="gap-2">
          <span>{t("next")}</span>
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </form>
  );
}
