"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ShieldAlert } from "lucide-react";
import { SecretField } from "@librehr/ui";
import type { EmployeeProfile } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";

type SensitiveField = "nationalId" | "iban";

/**
 * Sensitive statutory fields (EMP-004). Values are fetched only when asked
 * for, and a failed reveal is announced instead of leaving the mask in place.
 * Mount with `key={employee.id}` so a value never carries over to another
 * profile.
 */
export function SensitiveFieldReveal({
  employee,
}: {
  employee: EmployeeProfile;
}) {
  const tProfile = useTranslations("people.profile");
  const [revealed, setRevealed] = React.useState<
    Partial<Record<SensitiveField, string>>
  >({});
  const [revealError, setRevealError] = React.useState(false);

  const reveal = async (field: SensitiveField) => {
    if (revealed[field]) return;
    setRevealError(false);
    try {
      const res = await apiClient.revealEmployeeField(employee.id, field);
      setRevealed((current) => ({ ...current, [field]: res.value }));
    } catch {
      setRevealError(true);
    }
  };

  return (
    <div className="rounded-card border border-border bg-surface p-6 space-y-4">
      <div className="flex items-center justify-between border-b border-border pb-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-warning" />
          <h2 className="text-base font-semibold text-foreground">
            {tProfile("sensitiveTitle")}
          </h2>
        </div>
        <span className="text-xs text-muted-foreground">
          {tProfile("sensitiveNotice")}
        </span>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <SecretField
            label={tProfile("nationalId")}
            value={
              revealed.nationalId ??
              (employee.hasNationalId ? "••••••••X" : tProfile("notRecorded"))
            }
            onReveal={() => void reveal("nationalId")}
          />
        </div>

        <div>
          <SecretField
            label={tProfile("iban")}
            value={
              revealed.iban ??
              (employee.hasIban
                ? "ES•• •••• •••• •••• •••• ••••"
                : tProfile("notRecorded"))
            }
            onReveal={() => void reveal("iban")}
          />
        </div>
      </div>
      {revealError && (
        <p role="alert" className="text-sm text-danger">
          {tProfile("revealError")}
        </p>
      )}
    </div>
  );
}
