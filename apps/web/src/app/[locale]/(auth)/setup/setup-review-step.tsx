"use client";

// Wizard step 3: read-only summary and the final submit button.
import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Check } from "lucide-react";
import { Button } from "@librehr/ui";
import type { SetupFormData } from "./setup-types";

export function SetupReviewStep({
  formData,
  submitting,
  onBack,
  onSubmit,
}: {
  formData: SetupFormData;
  submitting: boolean;
  onBack: () => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("setup");
  const tCommon = useTranslations("common");
  const tRegions = useTranslations("regions");
  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="rounded-card border border-border bg-surface p-6 space-y-3 text-sm">
        <h3 className="font-semibold text-foreground border-b border-border pb-2">
          {t("summaryTitle")}
        </h3>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <span className="text-muted-foreground">{t("orgName")}:</span>
          <span className="font-medium text-foreground">
            {formData.orgName}
          </span>

          <span className="text-muted-foreground">{t("orgSlug")}:</span>
          <span className="font-mono text-foreground">{formData.orgSlug}</span>

          <span className="text-muted-foreground">{t("adminEmail")}:</span>
          <span className="text-foreground">{formData.adminEmail}</span>

          <span className="text-muted-foreground">{t("legalEntityName")}:</span>
          <span className="text-foreground">
            {formData.legalEntityName} ({formData.legalEntityCif})
          </span>

          <span className="text-muted-foreground">{t("locationName")}:</span>
          <span className="text-foreground">
            {formData.locationName} ({formData.locationCity},{" "}
            {tRegions(formData.locationRegion)})
          </span>
        </div>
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
        <Button type="submit" disabled={submitting} className="gap-2">
          <Check className="h-4 w-4" />
          <span>{submitting ? tCommon("loading") : t("submit")}</span>
        </Button>
      </div>
    </form>
  );
}
