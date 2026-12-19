"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { CheckCircle2, AlertCircle, ChevronLeft } from "lucide-react";
import { ConfirmDialog, PageHeader } from "@librehr/ui";
import { apiUrl, getApiClient } from "@/lib/api-client";
import {
  SSO_BREAK_GLASS_REQUIRED_CODE,
  type ProblemDetails,
  type SsoConfig,
  type SsoProvider,
} from "@librehr/contracts";
import { SsoCallbackCard } from "./sso-callback-card";
import { SsoConfigForm, type SsoFormFields } from "./sso-config-form";
import { SsoStoredConfig } from "./sso-stored-config";

export default function SsoSettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const t = useTranslations("settings");

  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");

  const [config, setConfig] = React.useState<SsoConfig | null>(null);
  const [fields, setFields] = React.useState<SsoFormFields>({
    provider: "google",
    clientId: "",
    clientSecret: "",
    issuerUrl: "https://accounts.google.com",
    allowedDomains: "",
    enabled: true,
    enforceSso: false,
  });
  const updateFields = (patch: Partial<SsoFormFields>) =>
    setFields((prev) => ({ ...prev, ...patch }));
  const { provider, clientId, clientSecret, issuerUrl, allowedDomains } =
    fields;
  const { enabled, enforceSso } = fields;

  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(
    null,
  );
  // LIC-003: SSO is a LibreHR Business feature.
  const [licenseRequired, setLicenseRequired] = React.useState(false);
  const [isDisabling, setIsDisabling] = React.useState(false);
  // AUTH-004: switching "Require SSO" on signs members out, so it is confirmed.
  const [confirmEnforce, setConfirmEnforce] = React.useState(false);

  // The API reports the redirect URI it sends (BETTER_AUTH_URL based); before
  // the first save, the API address as this browser reaches it.
  const callbackUrl =
    config?.redirectUri ??
    (typeof window !== "undefined" ? apiUrl("/v1/sso/callback") : "");

  const loadConfig = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const client = getApiClient();
      const current = await client.getSsoConfig();
      if (current) {
        setConfig(current);
        updateFields({
          provider: current.provider,
          clientId: current.clientId,
          issuerUrl: current.issuerUrl,
          allowedDomains: current.allowedDomains.join(", "),
          enabled: current.enabled,
          enforceSso: current.enforceSso,
        });
      }
      // Without a licence the stored configuration is still readable
      // (LIC-003), so the edition says whether it can be changed.
      // If the edition cannot be read, saving still answers LICENSE_REQUIRED.
      const edition = await client.getEdition().catch(() => null);
      if (edition && !edition.features?.includes("sso"))
        setLicenseRequired(true);
    } catch (err) {
      const problem = err as Partial<ProblemDetails> | null;
      if (problem?.code === "LICENSE_REQUIRED") {
        setLicenseRequired(true);
      } else {
        setErrorMessage(t("loadError"));
      }
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  React.useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const handleDisable = async () => {
    setIsDisabling(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const disabled = await getApiClient().disableSsoConfig();
      // Keep the token count (AUTH-004) if this response has none.
      setConfig((prev) => ({
        ...disabled,
        activePersonalAccessTokens:
          disabled.activePersonalAccessTokens ??
          prev?.activePersonalAccessTokens,
      }));
      setSuccessMessage(t("ssoDisabledSuccess"));
    } catch {
      setErrorMessage(t("ssoDisableError"));
    } finally {
      setIsDisabling(false);
    }
  };

  const handleProviderChange = (p: SsoProvider) => {
    updateFields({ provider: p });
    if (p === "google") {
      updateFields({ issuerUrl: "https://accounts.google.com" });
    } else if (p === "microsoft") {
      // Multi-tenant issuers (/common) are refused: the tenant ID is needed.
      updateFields({ issuerUrl: "" });
    } else if (!issuerUrl.startsWith("https://")) {
      updateFields({ issuerUrl: "https://auth.company.com" });
    }
  };

  const parseDomains = () =>
    allowedDomains
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (parseDomains().length === 0) {
      setErrorMessage(t("ssoDomainsRequired"));
      return;
    }
    if (enforceSso && !enabled) {
      setErrorMessage(t("ssoEnforceNeedsEnabled"));
      return;
    }
    if (enforceSso && !config?.enforceSso) {
      setConfirmEnforce(true);
      return;
    }
    void saveConfig();
  };

  const saveConfig = async () => {
    setIsSaving(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    const domains = parseDomains();

    try {
      const client = getApiClient();
      const saved = await client.saveSsoConfig({
        provider,
        clientId: clientId.trim(),
        // Omitted when blank: the API keeps the stored (encrypted) secret.
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
        issuerUrl: issuerUrl.trim(),
        allowedDomains: domains,
        enabled,
        enforceSso,
      });

      setConfig(saved);
      setSuccessMessage(t("ssoSavedSuccess"));
    } catch (err) {
      const problem = err as Partial<ProblemDetails> | null;
      const rejected = (field: string) =>
        problem?.errors?.some((issue) => issue.field === field) ?? false;
      setErrorMessage(
        problem?.code === SSO_BREAK_GLASS_REQUIRED_CODE
          ? t("ssoEnforceBreakGlassError")
          : rejected("enforceSso")
            ? t("ssoEnforceNeedsEnabled")
            : rejected("allowedDomains")
              ? t("ssoDomainsTaken")
              : rejected("issuerUrl")
                ? t("ssoIssuerUrlInvalid")
                : t("ssoSaveError"),
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb={
          <Link
            href={`/${locale}/settings`}
            className="inline-flex items-center gap-1 rounded-input text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {tNav("settings")}
          </Link>
        }
        title={t("ssoTitle")}
        description={t("ssoDescription")}
      />

      {successMessage && (
        <div
          role="status"
          className="rounded-card border border-success/30 bg-success/10 p-4 text-sm text-success flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4" />
          {successMessage}
        </div>
      )}

      {licenseRequired && (
        <div
          role="status"
          className="rounded-card border border-info/30 bg-info/10 p-4 text-sm text-foreground flex items-center gap-2"
        >
          <AlertCircle className="h-4 w-4 text-info" aria-hidden="true" />
          {t("ssoLicenseRequired")}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-card border border-danger/30 bg-danger/10 p-4 text-sm text-danger flex items-center gap-2"
        >
          <AlertCircle className="h-4 w-4" />
          {errorMessage}
        </div>
      )}

      {licenseRequired && config && (
        <SsoStoredConfig
          config={config}
          isDisabling={isDisabling}
          onDisable={handleDisable}
        />
      )}

      {!licenseRequired && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 space-y-6">
            <SsoConfigForm
              fields={fields}
              config={config}
              isBusy={isSaving || isLoading}
              onChange={updateFields}
              onProviderChange={handleProviderChange}
              onSubmit={handleSave}
            />
            <ConfirmDialog
              open={confirmEnforce}
              onOpenChange={setConfirmEnforce}
              title={t("ssoEnforceConfirmTitle")}
              description={t("ssoEnforceConfirmBody", {
                count: config?.activePersonalAccessTokens ?? 0,
              })}
              confirmText={t("ssoEnforceConfirm")}
              cancelText={tCommon("cancel")}
              isLoading={isSaving}
              onConfirm={saveConfig}
            />
          </div>

          {/* Callback URI Info Card */}
          <div className="space-y-4">
            <SsoCallbackCard callbackUrl={callbackUrl} />
          </div>
        </div>
      )}
    </div>
  );
}
