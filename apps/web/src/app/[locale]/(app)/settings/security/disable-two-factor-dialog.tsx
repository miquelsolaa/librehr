"use client";

// Asks for a current TOTP or recovery code before two-factor is disabled.
import * as React from "react";
import { useTranslations } from "next-intl";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@librehr/ui";

export function DisableTwoFactorDialog({
  open,
  onOpenChange,
  actionLoading,
  code,
  onCodeChange,
  error,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actionLoading: boolean;
  code: string;
  onCodeChange: (code: string) => void;
  error: string | null;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const t = useTranslations("settings");
  const tCommon = useTranslations("common");
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!actionLoading) onOpenChange(open);
      }}
    >
      <DialogContent>
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t("disableTwoFactor")}</DialogTitle>
            <DialogDescription>
              {t("disable2FaConfirm")} {t("disableTwoFactorDialogDescription")}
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
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "disable-2fa-error" : undefined}
              value={code}
              onChange={(e) => onCodeChange(e.target.value)}
              className="font-mono tracking-widest"
            />
            {error && (
              <p
                id="disable-2fa-error"
                role="alert"
                className="text-sm text-danger"
              >
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={actionLoading}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              variant="danger"
              isLoading={actionLoading}
              disabled={!code.trim()}
            >
              {t("disableTwoFactorConfirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
