"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { KeyRound } from "lucide-react";
import { KioskPinDialog } from "@/components/kiosk-pin-dialog";
import { KioskBadgeDialog } from "./kiosk-badge-dialog";

/** Kiosk PIN and badge access of one employee (TIM-010). */
export function KioskAccessCard({
  employeeId,
  isAdmin,
}: {
  employeeId: string;
  isAdmin: boolean;
}) {
  const tProfile = useTranslations("people.profile");
  const [pinSuccess, setPinSuccess] = React.useState(false);

  return (
    <div className="rounded-lg border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-primary" />
          <h2 className="text-base font-semibold text-foreground">
            {tProfile("kioskTitle")}
          </h2>
        </div>

        <KioskPinDialog
          employeeId={employeeId}
          onSaved={() => setPinSuccess(true)}
        />
      </div>

      <p className="text-xs text-muted-foreground">
        {pinSuccess ? tProfile("pinActive") : tProfile("pinHint")}
      </p>

      {isAdmin && <KioskBadgeDialog employeeId={employeeId} />}
    </div>
  );
}
