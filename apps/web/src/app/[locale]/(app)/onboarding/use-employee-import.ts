// CSV bulk import state for the onboarding page. A hook (not state inside the
// tab panel) so the pasted CSV survives switching tabs.
import * as React from "react";
import { useTranslations } from "next-intl";
import type { EmployeeImportValidationResponse } from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";

export function useEmployeeImport(
  setActionError: (message: string | null) => void,
) {
  const t = useTranslations("onboarding");
  const [csvContent, setCsvContent] = React.useState("");
  const [importReport, setImportReport] =
    React.useState<EmployeeImportValidationResponse | null>(null);
  const [validating, setValidating] = React.useState(false);
  const [importSuccess, setImportSuccess] = React.useState<string | null>(null);

  const handleValidateCsv = async (dryRun: boolean) => {
    if (!csvContent.trim()) return;
    const session = getStoredSession();
    if (!session) {
      setActionError(t("signInRequired"));
      return;
    }

    try {
      setValidating(true);
      setActionError(null);
      setImportSuccess(null);
      const client = getApiClient();
      const res = await client.importEmployeesCsv(csvContent, dryRun);
      setImportReport(res);
      if (!dryRun && res.valid) {
        setImportSuccess(t("importSuccess", { count: res.importedCount ?? 0 }));
        setCsvContent("");
      }
    } catch {
      setActionError(t("importError"));
    } finally {
      setValidating(false);
    }
  };

  return {
    csvContent,
    setCsvContent,
    importReport,
    validating,
    importSuccess,
    handleValidateCsv,
  };
}
