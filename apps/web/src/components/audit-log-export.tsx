"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button, Input } from "@librehr/ui";
import { ROLE_PERMISSIONS } from "@librehr/contracts";
import { apiClient } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";
import { AuditLogList, type AuditLogFilterValues } from "./audit-log-list";
import { AuditChainStatus } from "./audit-chain-status";

/**
 * ADM-002: filters of the audit log, with the on-screen list and the CSV
 * export. The export covers every entry the filters match, not one page.
 */
export function AuditLogExport() {
  const t = useTranslations("auditExport");
  const [canExport, setCanExport] = React.useState<boolean | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState(false);
  const [resourceType, setResourceType] = React.useState("");
  const [resourceId, setResourceId] = React.useState("");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [applied, setApplied] = React.useState<AuditLogFilterValues | null>(
    null,
  );

  React.useEffect(() => {
    const session = getStoredSession();
    setCanExport(
      (ROLE_PERMISSIONS[session?.role ?? ""] ?? []).some(
        (entry) =>
          entry.permission === "audit.read" && entry.scope === "organization",
      ),
    );
  }, []);

  // Both are YYYY-MM-DD, so text order is date order.
  const rangeInvalid = from !== "" && to !== "" && to < from;

  // Blank filters are left out, so an empty form means the whole log.
  function currentFilters(): AuditLogFilterValues {
    return {
      ...(resourceType.trim() ? { resourceType: resourceType.trim() } : {}),
      ...(resourceId.trim() ? { resourceId: resourceId.trim() } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }

  async function downloadAuditLog() {
    setExporting(true);
    setExportError(false);
    try {
      const csv = await apiClient.exportAuditLogCsv(currentFilters());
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
    <div className="space-y-4">
      <AuditChainStatus />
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
        <div className="space-y-1">
          <label htmlFor="audit-from" className="text-sm font-medium">
            {t("from")}
          </label>
          <Input
            id="audit-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="audit-to" className="text-sm font-medium">
            {t("to")}
          </label>
          <Input
            id="audit-to"
            type="date"
            value={to}
            aria-invalid={rangeInvalid}
            aria-describedby={rangeInvalid ? "audit-range-error" : undefined}
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
      </div>
      {rangeInvalid && (
        <p id="audit-range-error" role="alert" className="text-sm text-danger">
          {t("rangeError")}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={() => setApplied(currentFilters())}
          disabled={rangeInvalid}
        >
          {t("show")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void downloadAuditLog()}
          disabled={exporting || rangeInvalid}
        >
          {exporting ? t("downloading") : t("download")}
        </Button>
      </div>
      {exportError && (
        <p role="alert" className="text-sm text-danger">
          {t("downloadError")}
        </p>
      )}
      {applied && <AuditLogList filters={applied} />}
    </div>
  );
}
