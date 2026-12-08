"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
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
  const [resourceType, setResourceType] = React.useState("");
  const [resourceId, setResourceId] = React.useState("");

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
      // Blank filters are left out, so an empty field exports the whole log.
      const csv = await apiClient.exportAuditLogCsv({
        limit: EXPORT_LIMIT,
        ...(resourceType.trim() ? { resourceType: resourceType.trim() } : {}),
        ...(resourceId.trim() ? { resourceId: resourceId.trim() } : {}),
      });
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
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor="audit-resource-type" className="text-sm font-medium">
            {t("resourceType")}
          </label>
          <Input
            id="audit-resource-type"
            maxLength={100}
            value={resourceType}
            onChange={(e) => setResourceType(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="audit-resource-id" className="text-sm font-medium">
            {t("resourceId")}
          </label>
          <Input
            id="audit-resource-id"
            maxLength={200}
            value={resourceId}
            onChange={(e) => setResourceId(e.target.value)}
          />
        </div>
      </div>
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
