"use client";

// Personal two-factor card: status badge and the enable or disable action.
import { useTranslations } from "next-intl";
import { KeyRound, ShieldCheck, ShieldAlert } from "lucide-react";
import { Button } from "@librehr/ui";

export function TwoFactorCard({
  twoFactorEnabled,
  actionLoading,
  isLoading,
  onDisable,
  onSetup,
}: {
  twoFactorEnabled: boolean;
  actionLoading: boolean;
  isLoading: boolean;
  onDisable: () => void;
  onSetup: () => void | Promise<void>;
}) {
  const t = useTranslations("settings");
  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-input bg-primary/10">
            <KeyRound className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-foreground">
              {t("twoFactorUserTitle")}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t("twoFactorUserSubtitle")}
            </p>
          </div>
        </div>
        {twoFactorEnabled ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-success/10 px-2.5 py-1 text-xs font-medium text-success">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t("enabled")}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-xs font-medium text-muted-foreground">
            <ShieldAlert className="h-3.5 w-3.5" />
            {t("disabled")}
          </span>
        )}
      </div>

      <p className="text-sm text-muted-foreground leading-relaxed">
        {t("twoFactorExplanation")}
      </p>

      <div className="pt-2">
        {twoFactorEnabled ? (
          <Button
            variant="outline"
            className="text-danger border-danger/30 hover:bg-danger/10"
            onClick={onDisable}
            isLoading={actionLoading}
          >
            {t("disableTwoFactor")}
          </Button>
        ) : (
          <Button onClick={onSetup} isLoading={actionLoading || isLoading}>
            {t("setupTwoFactor")}
          </Button>
        )}
      </div>
    </div>
  );
}
