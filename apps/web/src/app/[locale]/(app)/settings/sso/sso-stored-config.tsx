"use client";

// Read-only view of the stored SSO configuration shown when the edition has
// no SSO licence (LIC-003); the only action left is to disable it.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, ConfirmDialog } from "@librehr/ui";
import type { SsoConfig } from "@librehr/contracts";

export function SsoStoredConfig({
  config,
  isDisabling,
  onDisable,
}: {
  config: SsoConfig;
  isDisabling: boolean;
  onDisable: () => void | Promise<void>;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [confirmDisable, setConfirmDisable] = React.useState(false);
  return (
    <section
      aria-labelledby="sso-stored"
      className="max-w-2xl space-y-4 rounded-card border border-border bg-surface p-6"
    >
      <div>
        <h2 id="sso-stored" className="text-base font-semibold text-foreground">
          {t("ssoStoredTitle")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("ssoStoredDescription")}
        </p>
      </div>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]">
        <dt className="text-muted-foreground">{t("ssoStoredStatus")}</dt>
        <dd className="font-medium text-foreground">
          {config.enabled ? t("ssoStoredStatusOn") : t("ssoStoredStatusOff")}
        </dd>
        <dt className="text-muted-foreground">{t("ssoClientIdLabel")}</dt>
        <dd className="break-all text-foreground">{config.clientId}</dd>
        <dt className="text-muted-foreground">{t("ssoIssuerUrlLabel")}</dt>
        <dd className="break-all text-foreground">{config.issuerUrl}</dd>
        <dt className="text-muted-foreground">{t("ssoAllowedDomainsLabel")}</dt>
        <dd className="wrap-break-word text-foreground">
          {config.allowedDomains.join(", ")}
        </dd>
      </dl>
      {config.enabled && (
        <Button
          variant="outline"
          onClick={() => setConfirmDisable(true)}
          disabled={isDisabling}
        >
          {t("ssoDisable")}
        </Button>
      )}
      <ConfirmDialog
        open={confirmDisable}
        onOpenChange={setConfirmDisable}
        title={t("ssoDisableConfirmTitle")}
        description={t("ssoDisableConfirmBody")}
        confirmText={t("ssoDisable")}
        cancelText={tCommon("cancel")}
        isLoading={isDisabling}
        onConfirm={onDisable}
      />
    </section>
  );
}
