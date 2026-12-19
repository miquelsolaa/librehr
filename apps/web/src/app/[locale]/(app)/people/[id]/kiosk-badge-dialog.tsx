"use client";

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
  DialogTrigger,
  Input,
} from "@librehr/ui";
import { BadgeIdSchema } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

/** Assigns or removes an employee's kiosk badge (TIM-010). Admins only. */
export function KioskBadgeDialog({ employeeId }: { employeeId: string }) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [badgeModalOpen, setBadgeModalOpen] = React.useState(false);
  const [kioskBadgeId, setKioskBadgeId] = React.useState("");
  const [badgeSubmitting, setBadgeSubmitting] = React.useState(false);
  const [badgeError, setBadgeError] = React.useState<
    "badgeInvalid" | "badgeTaken" | "badgeSaveError" | null
  >(null);
  const [badgeStatus, setBadgeStatus] = React.useState<
    "badgeSaved" | "badgeRemoved" | null
  >(null);

  const handleBadge = async (e: React.FormEvent | null, remove = false) => {
    e?.preventDefault();
    if (!remove && !BadgeIdSchema.safeParse(kioskBadgeId).success) {
      setBadgeError("badgeInvalid");
      return;
    }
    setBadgeSubmitting(true);
    setBadgeError(null);
    try {
      if (remove) await apiClient.clearEmployeeBadge(employeeId);
      else
        await apiClient.setEmployeeBadge(employeeId, { badgeId: kioskBadgeId });
      setBadgeStatus(remove ? "badgeRemoved" : "badgeSaved");
      setBadgeModalOpen(false);
      setKioskBadgeId("");
    } catch (err: unknown) {
      const problem =
        typeof err === "object" && err !== null
          ? (err as { code?: unknown; status?: unknown })
          : {};
      setBadgeError(
        problem.code === "BADGE_TAKEN"
          ? "badgeTaken"
          : problem.status === 400
            ? "badgeInvalid"
            : "badgeSaveError",
      );
    } finally {
      setBadgeSubmitting(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
      <p role="status" className="text-xs text-muted-foreground">
        {badgeStatus ? tProfile(badgeStatus) : null}
      </p>
      <Dialog
        open={badgeModalOpen}
        onOpenChange={(open) => {
          setBadgeModalOpen(open);
          setBadgeError(null);
        }}
      >
        <DialogTrigger asChild>
          <Button size="sm" variant="outline" className="text-xs">
            {tProfile("setBadge")}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tProfile("badgeDialogTitle")}</DialogTitle>
            <DialogDescription>
              {tProfile("badgeDialogDescription")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => void handleBadge(e)}
            className="space-y-4 pt-2"
            noValidate
          >
            <div className="space-y-1.5">
              <label
                htmlFor="kiosk-badge-input"
                className="text-xs font-medium text-foreground"
              >
                {tProfile("badgeLabel")}
              </label>
              <Input
                id="kiosk-badge-input"
                type="text"
                autoComplete="off"
                maxLength={64}
                placeholder={tProfile("badgePlaceholder")}
                value={kioskBadgeId}
                onChange={(e) => setKioskBadgeId(e.target.value)}
                aria-invalid={badgeError ? true : undefined}
                aria-describedby={
                  badgeError ? "kiosk-badge-error" : "kiosk-badge-hint"
                }
                required
              />
              {badgeError ? (
                <p
                  id="kiosk-badge-error"
                  role="alert"
                  className="text-xs text-danger"
                >
                  {tProfile(badgeError)}
                </p>
              ) : (
                <p
                  id="kiosk-badge-hint"
                  className="text-xs text-muted-foreground"
                >
                  {tProfile("badgeFormatHint")}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={badgeSubmitting}
                onClick={() => void handleBadge(null, true)}
              >
                {tProfile("removeBadge")}
              </Button>
              <Button type="submit" disabled={badgeSubmitting}>
                {badgeSubmitting ? tCommon("loading") : tProfile("saveBadge")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
