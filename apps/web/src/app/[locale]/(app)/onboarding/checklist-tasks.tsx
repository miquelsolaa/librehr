// Right column of the onboarding checklists tab: the tasks of the selected
// checklist, each with a completion toggle.
import { useTranslations } from "next-intl";
import { CheckCircle2, Circle } from "lucide-react";
import type { ChecklistInstance } from "@librehr/contracts";

export function ChecklistTasks({
  instance,
  pendingTaskId,
  onToggle,
}: {
  instance: ChecklistInstance | undefined;
  pendingTaskId: string | null;
  onToggle: (taskId: string, isCompleted: boolean) => void;
}) {
  const t = useTranslations("onboarding");
  return (
    <div className="md:col-span-2 space-y-4">
      <h2 className="text-base font-semibold text-foreground">
        {t("tasksTitle")}
      </h2>
      {instance ? (
        <div className="rounded-card border border-border bg-surface p-6 space-y-4">
          <div>
            <h3 className="text-lg font-semibold text-foreground">
              {instance.title}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {t("targetDate", { date: instance.baseDate })}
            </p>
          </div>

          <div className="divide-y divide-border rounded-lg border border-border">
            {(instance.tasks ?? []).length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground">
                {t("noTasks")}
              </div>
            ) : (
              instance.tasks?.map((task) => (
                <div
                  key={task.id}
                  className="flex items-start justify-between p-4 hover:bg-surface"
                >
                  <div className="flex items-start gap-3">
                    <button
                      type="button"
                      aria-label={t("taskToggle", { title: task.title })}
                      aria-pressed={task.isCompleted}
                      disabled={pendingTaskId !== null}
                      onClick={() => onToggle(task.id, !task.isCompleted)}
                      className="mt-0.5 text-muted-foreground hover:text-primary transition-colors"
                    >
                      {task.isCompleted ? (
                        <CheckCircle2 className="h-5 w-5 text-success" />
                      ) : (
                        <Circle className="h-5 w-5" />
                      )}
                    </button>
                    <div>
                      <div
                        className={`text-sm font-medium ${
                          task.isCompleted
                            ? "line-through text-muted-foreground"
                            : "text-foreground"
                        }`}
                      >
                        {task.title}
                      </div>
                      {task.description && (
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {task.description}
                        </div>
                      )}
                      <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                        <span className="capitalize font-medium text-foreground">
                          {t("roleLabel", { role: task.assignedRole })}
                        </span>
                        <span>•</span>
                        <span>{t("dueDate", { date: task.dueDate })}</span>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-border bg-surface p-8 text-center text-sm text-muted-foreground">
          {t("selectChecklist")}
        </div>
      )}
    </div>
  );
}
