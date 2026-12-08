"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import { ROLE_PERMISSIONS } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";

// ADM-002: the export returns at most 100 rows, the server's own cap.
const EXPORT_LIMIT = 100;

export function AuditLogExport() {
  const t = useTranslations("auditExport");
  const [canExport, setCanExport] = React.useState<boolean | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState(false);

  React.useEffect(() => {
    const session = getStoredSession();
    setCanExport(
      (ROLE_PERMISSIONS[session?.role ?? ""] ?? []).some(
        (entry) =>
          entry.permission === "audit.read" && entry.scope === "organization",
      ),
    );
  }, []);

  async function downloadAuditLog() {
    setExporting(true);
    setExportError(false);
    try {
      const csv = await apiClient.exportAuditLogCsv({ limit: EXPORT_LIMIT });
      const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  if (canExport === null) return null;

  if (!canExport) {
    return <p className="text-sm text-muted-foreground">{t("forbidden")}</p>;
  }

  return (
    <div className="space-y-3">
      <Button
        type="button"
        variant="outline"
        onClick={() => void downloadAuditLog()}
        disabled={exporting}
      >
        {exporting ? t("downloading") : t("download")}
      </Button>
      {exportError && (
        <p role="alert" className="text-sm text-danger">
          {t("downloadError")}
        </p>
      )}
    </div>
  );
}
