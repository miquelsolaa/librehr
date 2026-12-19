"use client";

// Admin-only organization policy: mandatory 2FA and what secondary leads see.
import { useTranslations } from "next-intl";
import { Shield } from "lucide-react";
import type { SecondaryLeadVisibility } from "@librehr/contracts";

export function OrgSecurityPolicyCard({
  requireTwoFactor,
  actionLoading,
  isLoading,
  leadVisibility,
  leadVisibilityLoadFailed,
  onToggleRequirement,
  onLeadVisibilityChange,
}: {
  requireTwoFactor: boolean;
  actionLoading: boolean;
  isLoading: boolean;
  leadVisibility: SecondaryLeadVisibility | null;
  leadVisibilityLoadFailed: boolean;
  onToggleRequirement: () => void | Promise<void>;
  onLeadVisibilityChange: (next: SecondaryLeadVisibility) => Promise<void>;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-input bg-primary/10">
          <Shield className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-foreground">
            {t("orgPolicyTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("orgPolicySubtitle")}
          </p>
        </div>
      </div>

      <p className="text-sm text-muted-foreground leading-relaxed">
        {t("orgPolicyExplanation")}
      </p>

      <div className="flex items-center justify-between rounded-input border border-border bg-background p-4">
        <div>
          <div
            id="require-2fa-label"
            className="text-sm font-medium text-foreground"
          >
            {t("requireTwoFactorAll")}
          </div>
          <div id="require-2fa-hint" className="text-xs text-muted-foreground">
            {t("requireTwoFactorHint")}
          </div>
        </div>
        <input
          type="checkbox"
          aria-labelledby="require-2fa-label"
          aria-describedby="require-2fa-hint"
          checked={requireTwoFactor}
          onChange={onToggleRequirement}
          disabled={actionLoading || isLoading}
          className="h-5 w-5 rounded-sm border-border text-primary focus:ring-primary cursor-pointer"
        />
      </div>

      <div className="space-y-1.5 rounded-input border border-border bg-background p-4">
        <label
          htmlFor="lead-visibility"
          className="text-sm font-medium text-foreground"
        >
          {t("leadVisibilityLabel")}
        </label>
        <p id="lead-visibility-hint" className="text-xs text-muted-foreground">
          {t("leadVisibilityHint")}
        </p>
        {leadVisibilityLoadFailed ? (
          <p className="text-sm text-danger">{t("leadVisibilityLoadError")}</p>
        ) : (
          <select
            id="lead-visibility"
            aria-describedby="lead-visibility-hint"
            className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
            value={leadVisibility ?? ""}
            disabled={actionLoading || leadVisibility === null}
            onChange={(e) =>
              void onLeadVisibilityChange(
                e.target.value as SecondaryLeadVisibility,
              )
            }
          >
            {leadVisibility === null && (
              <option value="">{tCommon("loading")}</option>
            )}
            <option value="off">{t("leadVisibilityOff")}</option>
            <option value="calendar">{t("leadVisibilityCalendar")}</option>
            <option value="profile">{t("leadVisibilityProfile")}</option>
          </select>
        )}
      </div>
    </div>
  );
}
