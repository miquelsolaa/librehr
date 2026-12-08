"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  Shield,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Copy,
  Check,
  ChevronLeft,
} from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  PageHeader,
} from "@librehr/ui";
import { SSO_BREAK_GLASS_REQUIRED_CODE } from "@librehr/contracts";
import type { SecondaryLeadVisibility } from "@librehr/contracts";
import { getApiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";
import { ActiveSessions } from "@/components/active-sessions";

type DisableErrorKey =
  | "twoFactorDisableInvalidCode"
  | "twoFactorDisableSessionExpired"
  | "twoFactorDisableForbidden"
  | "twoFactorDisableRateLimited"
  | "twoFactorDisableBreakGlass"
  | "twoFactorDisableError";

/** Maps the API problem (RFC 9457) from POST /v1/auth/2fa/disable to a message. */
function disableErrorKey(err: unknown): DisableErrorKey {
  if (typeof err !== "object" || err === null) return "twoFactorDisableError";
  const code = "code" in err ? err.code : undefined;
  const status = "status" in err ? err.status : undefined;
  if (code === "INVALID_2FA_CODE") return "twoFactorDisableInvalidCode";
  // AUTH-004: the last break-glass admin of an organization requiring SSO.
  if (code === SSO_BREAK_GLASS_REQUIRED_CODE)
    return "twoFactorDisableBreakGlass";
  if (status === 401) return "twoFactorDisableSessionExpired";
  if (status === 403) return "twoFactorDisableForbidden";
  if (status === 429) return "twoFactorDisableRateLimited";
  return "twoFactorDisableError";
}

export default function SecuritySettingsPage() {
  const params = useParams();
  const locale = (params?.["locale"] as string | undefined) ?? "ca";

  const t = useTranslations("settings");

  const tNav = useTranslations("nav");
  const tCommon = useTranslations("common");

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
  const [setupData, setSetupData] = React.useState<{
    secret: string;
    qrUri: string;
    recoveryCodes: string[];
  } | null>(null);
  const [verificationCode, setVerificationCode] = React.useState("");
  const [copiedCodes, setCopiedCodes] = React.useState(false);

  // Disable dialog state
  const [isDisableOpen, setIsDisableOpen] = React.useState(false);
  const [disableCode, setDisableCode] = React.useState("");
  const [disableError, setDisableError] = React.useState<string | null>(null);

  const isAdmin = session?.role === "admin";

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
    setErrorMessage(null);
    try {
      const client = getApiClient();
      // AUTH-003: the secret and recovery codes stay on the server; only the
      // code confirming the pending setup is sent.
      const { revokedTokens } = await client.enableTwoFactor({
        code: verificationCode.trim(),
      });

      setTwoFactorEnabled(true);
      setIsSetupOpen(false);
      // Enabling 2FA revokes the account's personal access tokens (issue
      // #35); say so, or an integration would just stop working.
      setSuccessMessage(
        revokedTokens > 0
          ? t("twoFactorEnabledTokensRevoked", { count: revokedTokens })
          : t("twoFactorEnabledSuccess"),
      );
    } catch {
      setErrorMessage(t("invalid2FaCode"));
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
    try {
      const client = getApiClient();
      await client.updateSecuritySettings({ requireTwoFactor: nextVal });
      setRequireTwoFactor(nextVal);
      setSuccessMessage(t("orgPolicyUpdatedSuccess"));
    } catch {
      setErrorMessage(t("orgPolicyUpdateError"));
    } finally {
      setActionLoading(false);
    }
  };

  const copyRecoveryCodes = () => {
    if (!setupData) return;
    navigator.clipboard.writeText(setupData.recoveryCodes.join("\n"));
    setCopiedCodes(true);
    setTimeout(() => setCopiedCodes(false), 2000);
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
        {/* Personal 2FA Card */}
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
                onClick={openDisableDialog}
                isLoading={actionLoading}
              >
                {t("disableTwoFactor")}
              </Button>
            ) : (
              <Button
                onClick={handleStartSetup}
                isLoading={actionLoading || isLoading}
              >
                {t("setupTwoFactor")}
              </Button>
            )}
          </div>
        </div>

        {/* Organization Security Policy Card */}
        {isAdmin && (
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
                <div
                  id="require-2fa-hint"
                  className="text-xs text-muted-foreground"
                >
                  {t("requireTwoFactorHint")}
                </div>
              </div>
              <input
                type="checkbox"
                aria-labelledby="require-2fa-label"
                aria-describedby="require-2fa-hint"
                checked={requireTwoFactor}
                onChange={handleToggleOrgRequirement}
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
              <p
                id="lead-visibility-hint"
                className="text-xs text-muted-foreground"
              >
                {t("leadVisibilityHint")}
              </p>
              {leadVisibilityLoadFailed ? (
                <p className="text-sm text-danger">
                  {t("leadVisibilityLoadError")}
                </p>
              ) : (
                <select
                  id="lead-visibility"
                  aria-describedby="lead-visibility-hint"
                  className="flex h-10 w-full rounded-input border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring"
                  value={leadVisibility ?? ""}
                  disabled={actionLoading || leadVisibility === null}
                  onChange={(e) =>
                    void handleLeadVisibilityChange(
                      e.target.value as SecondaryLeadVisibility,
                    )
                  }
                >
                  {leadVisibility === null && (
                    <option value="">{tCommon("loading")}</option>
                  )}
                  <option value="off">{t("leadVisibilityOff")}</option>
                  <option value="calendar">
                    {t("leadVisibilityCalendar")}
                  </option>
                  <option value="profile">{t("leadVisibilityProfile")}</option>
                </select>
              )}
            </div>
          </div>
        )}
      </div>

      <ActiveSessions locale={locale} />

      <Dialog
        open={isDisableOpen}
        onOpenChange={(open) => {
          if (!actionLoading) setIsDisableOpen(open);
        }}
      >
        <DialogContent>
          <form onSubmit={handleDisable} className="space-y-4" noValidate>
            <DialogHeader>
              <DialogTitle>{t("disableTwoFactor")}</DialogTitle>
              <DialogDescription>
                {t("disable2FaConfirm")}{" "}
                {t("disableTwoFactorDialogDescription")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <label
                htmlFor="disable-2fa-code"
                className="text-sm font-medium text-foreground"
              >
                {t("disableTwoFactorCodeLabel")}
              </label>
              <Input
                id="disable-2fa-code"
                name="code"
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                autoCapitalize="off"
                spellCheck={false}
                required
                aria-invalid={disableError ? true : undefined}
                aria-describedby={
                  disableError ? "disable-2fa-error" : undefined
                }
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                className="font-mono tracking-widest"
              />
              {disableError && (
                <p
                  id="disable-2fa-error"
                  role="alert"
                  className="text-sm text-danger"
                >
                  {disableError}
                </p>
              )}
            </div>
            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsDisableOpen(false)}
                disabled={actionLoading}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                variant="danger"
                isLoading={actionLoading}
                disabled={!disableCode.trim()}
              >
                {t("disableTwoFactorConfirm")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Setup 2FA Modal */}
      <Dialog
        open={isSetupOpen && setupData !== null}
        onOpenChange={(open) => {
          if (!open && !actionLoading) setIsSetupOpen(false);
        }}
      >
        {setupData && (
          <DialogContent
            // Recovery codes are on screen: a stray click outside must not
            // dismiss them. Esc and the explicit buttons still close.
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogHeader>
              <DialogTitle>{t("setupTwoFactorModalTitle")}</DialogTitle>
              <DialogDescription>
                {t("setupTwoFactorModalSubtitle")}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div>
                <div className="text-xs font-semibold text-foreground uppercase tracking-wider mb-2">
                  1. {t("scanQrCodeStep")}
                </div>
                <div className="rounded-input border border-border bg-surface p-3 font-mono text-xs break-all select-all">
                  {setupData.qrUri}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("secretKeyLabel")}:{" "}
                  <code className="font-mono font-bold text-foreground">
                    {setupData.secret}
                  </code>
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="text-xs font-semibold text-foreground uppercase tracking-wider">
                    2. {t("backupCodesStep")}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={copyRecoveryCodes}
                    className="h-7 text-xs flex items-center gap-1"
                  >
                    {copiedCodes ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-success" />
                        {tCommon("copied")}
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        {tCommon("copy")}
                      </>
                    )}
                  </Button>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-input border border-border bg-surface p-3 font-mono text-xs text-center">
                  {setupData.recoveryCodes.map((code) => (
                    <span key={code} className="p-1 rounded-sm bg-background">
                      {code}
                    </span>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {t("backupCodesNotice")}
                </p>
              </div>

              <form onSubmit={handleConfirmEnable} className="space-y-3">
                <div className="text-xs font-semibold text-foreground uppercase tracking-wider">
                  3. {t("verifyCodeStep")}
                </div>
                <Input
                  id="verificationCode"
                  name="verificationCode"
                  type="text"
                  required
                  autoFocus
                  placeholder="123456"
                  value={verificationCode}
                  aria-describedby="enableTwoFactorRevokesNotice"
                  onChange={(e) => setVerificationCode(e.target.value)}
                  className="text-center font-mono text-xl tracking-widest"
                />
                {/* Issue #35: say before enabling what it revokes. */}
                <p
                  id="enableTwoFactorRevokesNotice"
                  className="text-xs text-muted-foreground"
                >
                  {t("enableTwoFactorRevokesNotice")}
                </p>

                <div className="flex justify-end gap-2 pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsSetupOpen(false)}
                    disabled={actionLoading}
                  >
                    {tCommon("cancel")}
                  </Button>
                  <Button type="submit" isLoading={actionLoading}>
                    {t("enableTwoFactorButton")}
                  </Button>
                </div>
              </form>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
