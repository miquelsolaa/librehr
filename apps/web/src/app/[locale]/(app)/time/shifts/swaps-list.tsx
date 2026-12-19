import { useTranslations } from "next-intl";
import { ArrowLeftRight, CheckCircle2, XCircle } from "lucide-react";
import { Badge, Button } from "@librehr/ui";
import type { ShiftSwap } from "@librehr/contracts";

interface SwapsListProps {
  swaps: ShiftSwap[];
  /** The swap whose decision is in flight, if any. */
  decidingId: string | null;
  onDecide: (id: string, status: "approved" | "rejected") => void;
}

/** TIM-004: swap requests with their status and, when pending, a decision. */
export function SwapsList({ swaps, decidingId, onDecide }: SwapsListProps) {
  const t = useTranslations("timeTracking");
  const tTimeOff = useTranslations("timeOff");
  const tApprovals = useTranslations("approvals");

  const swapStatusLabel = (value: string): string => {
    switch (value) {
      case "approved":
        return tTimeOff("statusApproved");
      case "rejected":
        return tTimeOff("statusRejected");
      case "pending":
        return tTimeOff("statusPending");
      default:
        return value;
    }
  };

  const swapSubject = (s: ShiftSwap) =>
    t("swapParties", {
      requester: s.requesterName ?? t("requesterFallback"),
      target: s.targetEmployeeName ?? t("colleagueFallback"),
    });

  return (
    <div className="rounded-card border border-border bg-surface divide-y divide-border">
      {swaps.length === 0 ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {t("swapsEmpty")}
        </div>
      ) : (
        swaps.map((s) => (
          <div
            key={s.id}
            className="flex flex-col sm:flex-row sm:items-center sm:justify-between p-4 gap-3"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm text-foreground">
                  {s.requesterName ?? t("requesterFallback")}
                </span>
                <ArrowLeftRight
                  className="h-3.5 w-3.5 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="font-semibold text-sm text-foreground">
                  {s.targetEmployeeName ?? t("colleagueFallback")}
                </span>
                <Badge
                  variant={
                    s.status === "approved"
                      ? "success"
                      : s.status === "rejected"
                        ? "danger"
                        : "warning"
                  }
                >
                  {swapStatusLabel(s.status)}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {t.rich("swapDates", {
                  requesterDate: s.requesterDate,
                  targetDate: s.targetDate,
                  b: (chunks) => (
                    <span className="font-medium text-foreground">
                      {chunks}
                    </span>
                  ),
                })}
              </p>
              {s.reason && (
                <p className="text-xs italic text-muted-foreground">
                  "{s.reason}"
                </p>
              )}
            </div>

            {s.status === "pending" && (
              <div
                className="flex items-center gap-2"
                aria-busy={decidingId === s.id || undefined}
              >
                <Button
                  size="sm"
                  variant="outline"
                  className="gap-1 text-danger hover:bg-danger/10"
                  disabled={decidingId !== null}
                  aria-label={tApprovals("actionFor", {
                    action: t("rejectSwap"),
                    subject: swapSubject(s),
                  })}
                  onClick={() => onDecide(s.id, "rejected")}
                >
                  <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("rejectSwap")}</span>
                </Button>
                <Button
                  size="sm"
                  className="gap-1 bg-success hover:bg-success/90"
                  disabled={decidingId !== null}
                  aria-label={tApprovals("actionFor", {
                    action: t("approveSwap"),
                    subject: swapSubject(s),
                  })}
                  onClick={() => onDecide(s.id, "approved")}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("approveSwap")}</span>
                </Button>
              </div>
            )}
          </div>
        ))
      )}
    </div>
  );
}
