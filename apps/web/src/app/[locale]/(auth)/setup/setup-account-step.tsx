"use client";

// Wizard step 1: setup token, organization and first administrator.
import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "lucide-react";
import { Button, Input } from "@librehr/ui";
import { SetupTokenField } from "@/components/setup-token-field";
import type { SetupFieldUpdater, SetupFormData } from "./setup-types";

export function SetupAccountStep({
  formData,
  updateField,
  setupToken,
  tokenRejected,
  onTokenChange,
  onSubmit,
}: {
  formData: SetupFormData;
  updateField: SetupFieldUpdater;
  setupToken: string;
  tokenRejected: boolean;
  onTokenChange: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("setup");
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <SetupTokenField
        value={setupToken}
        invalid={tokenRejected}
        onChange={onTokenChange}
      />

      <div className="space-y-1.5">
        <label
          htmlFor="org-name"
          className="text-xs font-medium text-foreground"
        >
          {t("orgName")}
        </label>
        <Input
          id="org-name"
          required
          placeholder={t("orgNamePlaceholder")}
          value={formData.orgName}
          onChange={(e) => updateField("orgName", e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="org-slug"
          className="text-xs font-medium text-foreground"
        >
          {t("orgSlug")}
        </label>
        <Input
          id="org-slug"
          required
          placeholder="acme-iberia"
          value={formData.orgSlug}
          onChange={(e) => updateField("orgSlug", e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="admin-name"
          className="text-xs font-medium text-foreground"
        >
          {t("adminName")}
        </label>
        <Input
          id="admin-name"
          required
          placeholder="Marta Soler"
          value={formData.adminName}
          onChange={(e) => updateField("adminName", e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="admin-email"
          className="text-xs font-medium text-foreground"
        >
          {t("adminEmail")}
        </label>
        <Input
          id="admin-email"
          type="email"
          required
          placeholder="admin@acme.test"
          value={formData.adminEmail}
          onChange={(e) => updateField("adminEmail", e.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="admin-pass"
          className="text-xs font-medium text-foreground"
        >
          {t("adminPassword")}
        </label>
        <Input
          id="admin-pass"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          aria-describedby="admin-pass-hint"
          value={formData.adminPassword}
          onChange={(e) => updateField("adminPassword", e.target.value)}
        />
        <p id="admin-pass-hint" className="text-xs text-muted-foreground">
          {t("adminPasswordHint")}
        </p>
      </div>

      <div className="pt-4 flex justify-end">
        <Button type="submit" className="gap-2">
          <span>{t("next")}</span>
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </form>
  );
}
