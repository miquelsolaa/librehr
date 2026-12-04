"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
} from "@librehr/ui";
import { apiClient } from "@/lib/api-client";

/**
 * Sets an employee's kiosk PIN (TIM-010). A failed save keeps the dialog open
 * with an error: a PIN that silently was not stored would only surface at
 * the tablet, when the person tries to clock in.
 */
export function KioskPinDialog({
  employeeId,
  onSaved,
}: {
  employeeId: string;
  onSaved: () => void;
}) {
  const t = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [open, setOpen] = React.useState(false);
  const [pin, setPin] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  const changeOpen = (next: boolean) => {
    setOpen(next);
    setFailed(false);
    if (!next) setPin("");
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length < 4) return;
    setSubmitting(true);
    setFailed(false);
    try {
      await apiClient.setEmployeePin(employeeId, { pin });
      setOpen(false);
      setPin("");
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="gap-1.5 text-xs">
          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
          {t("setPin")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("pinDialogTitle")}</DialogTitle>
          <DialogDescription>{t("pinDialogDescription")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <label
              htmlFor="kiosk-pin-input"
              className="text-xs font-medium text-foreground"
            >
              {t("pinLabel")}
            </label>
            <Input
              id="kiosk-pin-input"
              type="password"
              placeholder="••••"
              maxLength={8}
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              aria-invalid={failed ? true : undefined}
              aria-describedby={failed ? "kiosk-pin-error" : undefined}
              required
            />
            {failed && (
              <p
                id="kiosk-pin-error"
                role="alert"
                className="text-xs text-danger"
              >
                {t("pinSaveError")}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => changeOpen(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting || pin.length < 4}>
              {submitting ? tCommon("loading") : t("savePin")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
