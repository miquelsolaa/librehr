"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@librehr/ui";
import type { SecondaryLeadVisibility } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";
import { ActiveSessions } from "@/components/active-sessions";
import { useMe } from "@/components/me-provider";
import { problemOf } from "@/lib/problem";
import { disableErrorKey } from "./disable-error-key";
import { DisableTwoFactorDialog } from "./disable-two-factor-dialog";
import { OrgSecurityPolicyCard } from "./org-security-policy-card";
import {
  SetupTwoFactorDialog,
  type TwoFactorSetupData,
} from "./setup-two-factor-dialog";
import { TwoFactorCard } from "./two-factor-card";

export default function SecuritySettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const t = useTranslations("settings");

  const tNav = useTranslations("nav");

  const [session, setSession] = React.useState(getStoredSession());
  const [twoFactorEnabled, setTwoFactorEnabled] = React.useState(false);
  const [requireTwoFactor, setRequireTwoFactor] = React.useState(false);
  // ORG-007 (ADR 0008 decision 8): what leads of departments, projects and
  // areas see of their members. Null until loaded (or when loading failed).
  const [leadVisibility, setLeadVisibility] =
    React.useState<SecondaryLeadVisibility | null>(null);
  const [leadVisibilityLoadFailed, setLeadVisibilityLoadFailed] =
    React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [actionLoading, setActionLoading] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(
    null,
  );

  // Setup Modal State
  const [isSetupOpen, setIsSetupOpen] = React.useState(false);
  const [setupData, setSetupData] = React.useState<TwoFactorSetupData | null>(
    null,
  );
  const [verificationCode, setVerificationCode] = React.useState("");
  const [setupError, setSetupError] = React.useState<string | null>(null);

  // Disable dialog state
  const [isDisableOpen, setIsDisableOpen] = React.useState(false);
  const [disableCode, setDisableCode] = React.useState("");
  const [disableError, setDisableError] = React.useState<string | null>(null);

  // AUTH-003: while the organization requires 2FA and this account has
  // none, this page is the only one open; the policy card cannot be used.
  const me = useMe();
  const mustEnrol = me.data?.twoFactorEnrolmentRequired === true;
  const isAdmin = session?.role === "admin" && !mustEnrol;

  const loadData = React.useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const client = getApiClient();
      const me = await client.getMe();
      setTwoFactorEnabled(me.user.twoFactorEnabled ?? false);

      if (me.organization.requireTwoFactor !== undefined) {
        setRequireTwoFactor(me.organization.requireTwoFactor);
      }
    } catch {
      setErrorMessage(t("loadError"));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  React.useEffect(() => {
    setSession(getStoredSession());
    loadData();
  }, [loadData]);

  const handleStartSetup = async () => {
    setActionLoading(true);
    setErrorMessage(null);
    try {
      const client = getApiClient();
      const data = await client.setupTwoFactor();
      setSetupData(data);
      setIsSetupOpen(true);
      setVerificationCode("");
      setSetupError(null);
    } catch {
      setErrorMessage(t("twoFactorSetupError"));
    } finally {
      setActionLoading(false);
    }
  };

  const handleConfirmEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!setupData) return;

    setActionLoading(true);
    setSetupError(null);
    try {
      const client = getApiClient();
      // AUTH-003: the secret and recovery codes stay on the server; only the
      // code confirming the pending setup is sent.
      const { revokedTokens } = await client.enableTwoFactor({
        code: verificationCode.trim(),
      });

      setTwoFactorEnabled(true);
      setIsSetupOpen(false);
      // Lifts the enrolment shell when the organization required this.
      if (mustEnrol) me.refresh();
      // Enabling 2FA revokes the account's personal access tokens (issue
      // #35); say so, or an integration would just stop working.
      setSuccessMessage(
        revokedTokens > 0
          ? t("twoFactorEnabledTokensRevoked", { count: revokedTokens })
          : t("twoFactorEnabledSuccess"),
      );
    } catch {
      setSetupError(t("invalid2FaCode"));
    } finally {
      setActionLoading(false);
    }
  };

  const openDisableDialog = () => {
    setDisableCode("");
    setDisableError(null);
    setSuccessMessage(null);
    setIsDisableOpen(true);
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    // AUTH-003: the API requires a current TOTP or recovery code to disable.
    const code = disableCode.trim();
    if (!code) return;

    setActionLoading(true);
    setDisableError(null);
    try {
      const client = getApiClient();
      await client.disableTwoFactor({ code });
      setTwoFactorEnabled(false);
      setIsDisableOpen(false);
      setSuccessMessage(t("twoFactorDisabledSuccess"));
    } catch (err) {
      setDisableCode("");
      setDisableError(t(disableErrorKey(err)));
    } finally {
      setActionLoading(false);
    }
  };

  React.useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    getApiClient()
      .getSecuritySettings()
      .then((settings) => {
        if (!cancelled) setLeadVisibility(settings.secondaryLeadVisibility);
      })
      .catch(() => {
        if (!cancelled) setLeadVisibilityLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  const handleLeadVisibilityChange = async (next: SecondaryLeadVisibility) => {
    setActionLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const saved = await getApiClient().updateSecuritySettings({
        secondaryLeadVisibility: next,
      });
      setLeadVisibility(saved.secondaryLeadVisibility);
      setSuccessMessage(t("orgPolicyUpdatedSuccess"));
    } catch {
      setErrorMessage(t("orgPolicyUpdateError"));
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleOrgRequirement = async () => {
    const nextVal = !requireTwoFactor;
    setActionLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const client = getApiClient();
      await client.updateSecuritySettings({ requireTwoFactor: nextVal });
      setRequireTwoFactor(nextVal);
      setSuccessMessage(t("orgPolicyUpdatedSuccess"));
    } catch (err) {
      setErrorMessage(
        problemOf(err)?.code === "TWO_FACTOR_REQUIRED_TO_ENFORCE"
          ? t("twoFactorRequiredToEnforce")
          : t("orgPolicyUpdateError"),
      );
    } finally {
      setActionLoading(false);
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
        title={t("securityTitle")}
        description={t("securityDescription")}
      />

      {successMessage && (
        <div
          role="status"
          className="rounded-card border border-success/30 bg-success/10 p-4 text-sm text-success"
        >
          {successMessage}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-card border border-danger/30 bg-danger/10 p-4 text-sm text-danger"
        >
          {errorMessage}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <TwoFactorCard
          twoFactorEnabled={twoFactorEnabled}
          actionLoading={actionLoading}
          isLoading={isLoading}
          onDisable={openDisableDialog}
          onSetup={handleStartSetup}
        />

        {isAdmin && (
          <OrgSecurityPolicyCard
            requireTwoFactor={requireTwoFactor}
            actionLoading={actionLoading}
            isLoading={isLoading}
            leadVisibility={leadVisibility}
            leadVisibilityLoadFailed={leadVisibilityLoadFailed}
            onToggleRequirement={handleToggleOrgRequirement}
            onLeadVisibilityChange={handleLeadVisibilityChange}
          />
        )}
      </div>

      <ActiveSessions locale={locale} />

      <DisableTwoFactorDialog
        open={isDisableOpen}
        onOpenChange={setIsDisableOpen}
        actionLoading={actionLoading}
        code={disableCode}
        onCodeChange={setDisableCode}
        error={disableError}
        onSubmit={handleDisable}
      />

      <SetupTwoFactorDialog
        open={isSetupOpen}
        setupData={setupData}
        actionLoading={actionLoading}
        verificationCode={verificationCode}
        onVerificationCodeChange={setVerificationCode}
        error={setupError}
        onClose={() => setIsSetupOpen(false)}
        onSubmit={handleConfirmEnable}
      />
    </div>
  );
}
