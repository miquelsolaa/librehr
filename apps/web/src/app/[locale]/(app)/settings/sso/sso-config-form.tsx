"use client";

// The SSO provider form. Field values live in the page so its save and
// validation logic stays in one place; this file only renders them.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import type { SsoConfig, SsoProvider } from "@librehr/contracts";

export interface SsoFormFields {
  provider: SsoProvider;
  clientId: string;
  clientSecret: string;
  issuerUrl: string;
  allowedDomains: string;
  enabled: boolean;
  enforceSso: boolean;
}

export function SsoConfigForm({
  fields,
  config,
  isBusy,
  onChange,
  onProviderChange,
  onSubmit,
}: {
  fields: SsoFormFields;
  config: SsoConfig | null;
  isBusy: boolean;
  onChange: (patch: Partial<SsoFormFields>) => void;
  onProviderChange: (provider: SsoProvider) => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  return (
    <form
      onSubmit={onSubmit}
      className="rounded-card border border-border bg-surface p-6 space-y-5"
    >
      <div>
        <label className="block text-sm font-medium text-foreground mb-2">
          {t("ssoProviderLabel")}
        </label>
        <div className="grid grid-cols-3 gap-3">
          {[
            { id: "google", label: "Google Workspace" },
            { id: "microsoft", label: "Microsoft Entra ID" },
            { id: "generic_oidc", label: t("ssoGenericOidc") },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onProviderChange(item.id as SsoProvider)}
              aria-pressed={fields.provider === item.id}
              className={`rounded-card border p-3 text-center text-sm font-medium transition-all cursor-pointer ${
                fields.provider === item.id
                  ? "border-primary bg-primary/10 text-primary font-bold"
                  : "border-border bg-background text-muted-foreground hover:bg-surface-raised"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <label
          htmlFor="clientId"
          className="block text-sm font-medium text-foreground"
        >
          {t("ssoClientIdLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <Input
          id="clientId"
          name="clientId"
          required
          value={fields.clientId}
          onChange={(e) => onChange({ clientId: e.target.value })}
          placeholder="client-id-xyz.apps.googleusercontent.com"
          className="mt-1"
        />
      </div>

      <div>
        <label
          htmlFor="clientSecret"
          className="block text-sm font-medium text-foreground"
        >
          {t("ssoClientSecretLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {config ? t("ssoClientSecretLeaveBlank") : tCommon("required")}
          </span>
        </label>
        <Input
          id="clientSecret"
          name="clientSecret"
          type="password"
          required={!config}
          value={fields.clientSecret}
          onChange={(e) => onChange({ clientSecret: e.target.value })}
          placeholder={config ? "••••••••••••••••" : "GOCSPX-..."}
          className="mt-1 font-mono"
        />
      </div>

      <div>
        <label
          htmlFor="issuerUrl"
          className="block text-sm font-medium text-foreground"
        >
          {t("ssoIssuerUrlLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <Input
          id="issuerUrl"
          name="issuerUrl"
          required
          value={fields.issuerUrl}
          onChange={(e) => onChange({ issuerUrl: e.target.value })}
          placeholder={
            fields.provider === "microsoft"
              ? "https://login.microsoftonline.com/<tenant-id>/v2.0"
              : "https://accounts.google.com"
          }
          aria-describedby="issuerUrl-hint"
          className="mt-1 font-mono text-xs"
        />
        <p id="issuerUrl-hint" className="text-xs text-muted-foreground mt-1">
          {t("ssoIssuerUrlHint")}
        </p>
      </div>

      <div>
        <label
          htmlFor="allowedDomains"
          className="block text-sm font-medium text-foreground"
        >
          {t("ssoAllowedDomainsLabel")}{" "}
          <span className="text-xs text-muted-foreground">
            {tCommon("required")}
          </span>
        </label>
        <Input
          id="allowedDomains"
          name="allowedDomains"
          required
          value={fields.allowedDomains}
          onChange={(e) => onChange({ allowedDomains: e.target.value })}
          placeholder="acme.corp, acme.es"
          className="mt-1"
        />
        <p className="text-xs text-muted-foreground mt-1">
          {t("ssoAllowedDomainsHint")}
        </p>
      </div>

      <div className="pt-2 border-t border-border space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div
              id="sso-enabled-label"
              className="text-sm font-medium text-foreground"
            >
              {t("ssoEnabledLabel")}
            </div>
            <div
              id="sso-enabled-hint"
              className="text-xs text-muted-foreground"
            >
              {t("ssoEnabledHint")}
            </div>
          </div>
          <input
            type="checkbox"
            aria-labelledby="sso-enabled-label"
            aria-describedby="sso-enabled-hint"
            checked={fields.enabled}
            onChange={(e) => onChange({ enabled: e.target.checked })}
            className="h-5 w-5 rounded-sm border-border text-primary focus:ring-primary cursor-pointer"
          />
        </div>

        <div className="flex items-center justify-between">
          <div>
            <div
              id="sso-enforce-label"
              className="text-sm font-medium text-foreground"
            >
              {t("ssoEnforceLabel")}
            </div>
            <div
              id="sso-enforce-hint"
              className="text-xs text-muted-foreground"
            >
              {t("ssoEnforceHint")}
            </div>
          </div>
          <input
            type="checkbox"
            aria-labelledby="sso-enforce-label"
            aria-describedby="sso-enforce-hint"
            checked={fields.enforceSso}
            onChange={(e) => onChange({ enforceSso: e.target.checked })}
            className="h-5 w-5 rounded-sm border-border text-primary focus:ring-primary cursor-pointer"
          />
        </div>
      </div>

      <div className="pt-2">
        <Button type="submit" isLoading={isBusy}>
          {t("saveSsoButton")}
        </Button>
      </div>
    </form>
  );
}
