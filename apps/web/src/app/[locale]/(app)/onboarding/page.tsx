"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { UserCheck, FileSpreadsheet } from "lucide-react";
import { Button, PageHeader } from "@librehr/ui";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import type { ChecklistInstance } from "@librehr/contracts";
import { ChecklistList } from "./checklist-list";
import { ChecklistTasks } from "./checklist-tasks";
import { ImportPanel } from "./import-panel";
import { useEmployeeImport } from "./use-employee-import";

export default function OnboardingPage() {
  const t = useTranslations("onboarding");

  const [activeTab, setActiveTab] = React.useState<"checklists" | "import">(
    "checklists",
  );
  const [instances, setInstances] = React.useState<ChecklistInstance[]>([]);
  const [selectedInstanceId, setSelectedInstanceId] = React.useState<
    string | null
  >(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<
    "signInRequired" | "loadError" | null
  >(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [pendingTaskId, setPendingTaskId] = React.useState<string | null>(null);

  const bulkImport = useEmployeeImport(setActionError);

  const fetchChecklists = React.useCallback(async () => {
    const session = getStoredSession();
    if (!session) {
      setInstances([]);
      setLoadError("signInRequired");
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setLoadError(null);
      const client = getApiClient();
      const insts = await client.listChecklistInstances();
      setInstances(insts);
      if (insts.length > 0 && !selectedInstanceId) {
        setSelectedInstanceId(insts[0]?.id ?? null);
      }
    } catch {
      setInstances([]);
      setLoadError("loadError");
    } finally {
      setLoading(false);
    }
  }, [selectedInstanceId]);

  React.useEffect(() => {
    void fetchChecklists();
  }, [fetchChecklists]);

  const handleToggleTask = async (taskId: string, isCompleted: boolean) => {
    const session = getStoredSession();
    if (!session) {
      setActionError(t("signInRequired"));
      return;
    }

    try {
      setActionError(null);
      setPendingTaskId(taskId);
      const client = getApiClient();
      await client.toggleChecklistTask(taskId, isCompleted);
      await fetchChecklists();
    } catch {
      setActionError(t("taskError"));
    } finally {
      setPendingTaskId(null);
    }
  };

  const selectedInstance = instances.find((i) => i.id === selectedInstanceId);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("subtitle")}
        actions={
          <>
            <Button
              variant={activeTab === "checklists" ? "default" : "outline"}
              size="sm"
              onClick={() => setActiveTab("checklists")}
            >
              <UserCheck className="h-4 w-4 mr-1.5" />
              {t("tabChecklists")}
            </Button>
            <Button
              variant={activeTab === "import" ? "default" : "outline"}
              size="sm"
              onClick={() => setActiveTab("import")}
            >
              <FileSpreadsheet className="h-4 w-4 mr-1.5" />
              {t("tabImport")}
            </Button>
          </>
        }
      />

      {actionError && (
        <p
          role="alert"
          className="rounded-lg border border-danger p-4 text-sm text-danger"
        >
          {actionError}
        </p>
      )}

      {activeTab === "checklists" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <ChecklistList
            instances={instances}
            selectedInstanceId={selectedInstanceId}
            loading={loading}
            loadError={loadError}
            onSelect={setSelectedInstanceId}
            onRetry={() => void fetchChecklists()}
          />
          <ChecklistTasks
            instance={selectedInstance}
            pendingTaskId={pendingTaskId}
            onToggle={(taskId, done) => void handleToggleTask(taskId, done)}
          />
        </div>
      )}

      {activeTab === "import" && (
        <ImportPanel
          csvContent={bulkImport.csvContent}
          onCsvChange={bulkImport.setCsvContent}
          importReport={bulkImport.importReport}
          importSuccess={bulkImport.importSuccess}
          validating={bulkImport.validating}
          onValidate={(dryRun) => void bulkImport.handleValidateCsv(dryRun)}
        />
      )}
    </div>
  );
}
