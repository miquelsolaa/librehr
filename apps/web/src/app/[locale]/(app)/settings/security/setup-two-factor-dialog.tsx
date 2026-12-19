"use client";

// Enrolment dialog: QR URI, one-time recovery codes and the confirm code.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Copy, Check } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
} from "@librehr/ui";

export interface TwoFactorSetupData {
  secret: string;
  qrUri: string;
  recoveryCodes: string[];
}

export function SetupTwoFactorDialog({
  open,
  setupData,
  actionLoading,
  verificationCode,
  onVerificationCodeChange,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  setupData: TwoFactorSetupData | null;
  actionLoading: boolean;
  verificationCode: string;
  onVerificationCodeChange: (code: string) => void;
  /** Why the code was refused, shown inside the dialog next to the field. */
  error: string | null;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  const [copiedCodes, setCopiedCodes] = React.useState(false);

  const copyRecoveryCodes = () => {
    if (!setupData) return;
    navigator.clipboard.writeText(setupData.recoveryCodes.join("\n"));
    setCopiedCodes(true);
    setTimeout(() => setCopiedCodes(false), 2000);
  };

  return (
    <Dialog
      open={open && setupData !== null}
      onOpenChange={(next) => {
        if (!next && !actionLoading) onClose();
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

            <form onSubmit={onSubmit} className="space-y-3">
              <label
                htmlFor="verificationCode"
                className="block text-xs font-semibold text-foreground uppercase tracking-wider"
              >
                3. {t("verifyCodeStep")}
              </label>
              <Input
                id="verificationCode"
                name="verificationCode"
                type="text"
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                value={verificationCode}
                aria-invalid={error ? true : undefined}
                aria-describedby={
                  error
                    ? "setup-2fa-error enableTwoFactorRevokesNotice"
                    : "enableTwoFactorRevokesNotice"
                }
                onChange={(e) => onVerificationCodeChange(e.target.value)}
                className="text-center font-mono text-xl tracking-widest"
              />
              {/* Inside the modal: outside it, the error would sit behind
                  the dialog, out of reach of focus and screen readers. */}
              {error && (
                <p
                  id="setup-2fa-error"
                  role="alert"
                  className="text-sm text-danger"
                >
                  {error}
                </p>
              )}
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
                  onClick={onClose}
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
  );
}
