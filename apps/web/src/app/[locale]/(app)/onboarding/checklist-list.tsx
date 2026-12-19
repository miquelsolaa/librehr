// Left column of the onboarding checklists tab: one selectable card per
// checklist instance, with loading, error and empty states.
import { useTranslations } from "next-intl";
import { Calendar } from "lucide-react";
import { Button } from "@librehr/ui";
import type { ChecklistInstance } from "@librehr/contracts";

export function ChecklistList({
  instances,
  selectedInstanceId,
  loading,
  loadError,
  onSelect,
  onRetry,
}: {
  instances: ChecklistInstance[];
  selectedInstanceId: string | null;
  loading: boolean;
  loadError: "signInRequired" | "loadError" | null;
  onSelect: (id: string) => void;
  onRetry: () => void;
}) {
  const t = useTranslations("onboarding");
  return (
    <div className="space-y-3 md:col-span-1">
      <h2 className="text-base font-semibold text-foreground">
        {t("tabChecklists")}
      </h2>
      {loading ? (
        <div className="p-4 text-sm text-muted-foreground">{t("loading")}</div>
      ) : loadError ? (
        <div
          role="alert"
          className="space-y-3 rounded-lg border border-border p-6 text-center text-sm"
        >
          <p>{t(loadError)}</p>
          {loadError === "loadError" && (
            <Button variant="outline" onClick={onRetry}>
              {t("retry")}
            </Button>
          )}
        </div>
      ) : instances.length === 0 ? (
        <div className="rounded-lg border border-border p-6 text-center text-sm text-muted-foreground bg-surface">
          {t("emptyChecklists")}
        </div>
      ) : (
        instances.map((inst) => {
          const percent =
            inst.totalTasks > 0
              ? Math.round((inst.completedTasks / inst.totalTasks) * 100)
              : 0;
          const isSelected = inst.id === selectedInstanceId;

          return (
            <button
              type="button"
              key={inst.id}
              aria-pressed={isSelected}
              onClick={() => onSelect(inst.id)}
              className={`w-full cursor-pointer rounded-lg border p-4 text-left transition-colors focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-focus-ring ${
                isSelected
                  ? "border-primary bg-primary/5"
                  : "border-border bg-surface hover:bg-accent"
              }`}
            >
              <div className="flex items-start justify-between">
                <h3 className="font-medium text-foreground text-sm">
                  {inst.title}
                </h3>
                <span
                  className={`text-xs px-1.5 py-0.5 rounded-sm font-medium ${
                    inst.status === "completed"
                      ? "bg-success/10 text-success"
                      : "bg-info/10 text-info"
                  }`}
                >
                  {inst.status === "completed"
                    ? t("statusCompleted")
                    : t("statusInProgress")}
                </span>
              </div>
              <div className="flex items-center gap-2 mt-2 text-xs text-muted-foreground">
                <Calendar className="h-3.5 w-3.5" />
                <span>{inst.baseDate}</span>
              </div>
              <div className="mt-3">
                <div className="flex justify-between text-xs text-muted-foreground mb-1">
                  <span>{t("colProgress")}</span>
                  <span>
                    {inst.completedTasks}/{inst.totalTasks} ({percent}%)
                  </span>
                </div>
                <div className="h-1.5 w-full bg-border rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary rounded-full transition-all"
                    style={{ width: `${percent}%` }}
                  />
                </div>
              </div>
            </button>
          );
        })
      )}
    </div>
  );
}
