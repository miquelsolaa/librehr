"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ShieldOff } from "lucide-react";
import { SSO_BREAK_GLASS_REQUIRED_CODE } from "@librehr/contracts";
import { Button, ConfirmDialog } from "@librehr/ui";
import { apiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";

type ResetError =
  | "twoFactorResetNotEnabled"
  | "twoFactorResetOtherOrganization"
  | "twoFactorResetBreakGlass"
  | "twoFactorResetError";

function resetErrorKey(err: unknown): ResetError {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? err.code
      : undefined;
  if (code === "TWO_FACTOR_NOT_ENABLED") return "twoFactorResetNotEnabled";
  if (code === "TWO_FACTOR_RESET_OTHER_ORGANIZATION")
    return "twoFactorResetOtherOrganization";
  if (code === SSO_BREAK_GLASS_REQUIRED_CODE) return "twoFactorResetBreakGlass";
  return "twoFactorResetError";
}

/**
 * AUTH-003: an admin resets the second factor of a member who lost it. Not
 * shown on the admin's own profile (the API refuses that too) or for an
 * employee without an account.
 */
export function TwoFactorResetCard({
  employeeId,
  userId,
}: {
  employeeId: string;
  userId: string | null;
}) {
  const tProfile = useTranslations("people.profile");
  const tCommon = useTranslations("common");
  const [viewerId, setViewerId] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState<ResetError | null>(null);

  React.useEffect(() => {
    setViewerId(getStoredSession()?.userId ?? null);
  }, []);

  if (!userId || viewerId === null || viewerId === userId) return null;

  const handleReset = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.resetMemberTwoFactor(employeeId);
      setDone(true);
    } catch (err) {
      setError(resetErrorKey(err));
    } finally {
      setOpen(false);
      setBusy(false);
    }
  };

  return (
    <section
      aria-labelledby="two-factor-reset-heading"
      className="rounded-lg border border-border bg-surface p-6 space-y-4"
    >
      <div className="flex items-center gap-2">
        <ShieldOff className="h-4 w-4 text-primary" aria-hidden="true" />
        <h2
          id="two-factor-reset-heading"
          className="text-base font-semibold text-foreground"
        >
          {tProfile("twoFactorResetTitle")}
        </h2>
      </div>
      <p className="text-xs text-muted-foreground">
        {tProfile("twoFactorResetHint")}
      </p>
      {done && (
        <p role="status" className="text-sm text-success">
          {tProfile("twoFactorResetDone")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {tProfile(error)}
        </p>
      )}
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => {
          setDone(false);
          setError(null);
          setOpen(true);
        }}
      >
        {tProfile("twoFactorResetButton")}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={tProfile("twoFactorResetConfirmTitle")}
        description={tProfile("twoFactorResetConfirmDescription")}
        confirmText={tProfile("twoFactorResetButton")}
        cancelText={tCommon("cancel")}
        onConfirm={handleReset}
        isLoading={busy}
        variant="danger"
      />
    </section>
  );
}
