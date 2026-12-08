"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { apiUrl, filenameFromContentDisposition } from "@/lib/api-client";
import { getStoredSession } from "@/lib/auth";
import type { DirectoryFilterValues } from "./directory-filters";

/**
 * EMP-001: downloads the directory as CSV with the filters on screen. Shown
 * only to roles the API lets export (admin and manager); the API still
 * decides, so a stale or wrong role here only shows an error.
 */
export function DirectoryExportButton({
  filters,
}: {
  filters: DirectoryFilterValues;
}) {
  const t = useTranslations("people");
  const [canExport, setCanExport] = React.useState(false);
  const [exporting, setExporting] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    const role = getStoredSession()?.role;
    setCanExport(role === "admin" || role === "manager");
  }, []);

  if (!canExport) return null;

  async function download() {
    setExporting(true);
    setFailed(false);
    const params = new URLSearchParams();
    if (filters.search) params.set("search", filters.search);
    if (filters.departmentId) params.set("departmentId", filters.departmentId);
    if (filters.groupId) params.set("groupId", filters.groupId);
    if (filters.departmentId && filters.primaryOnly)
      params.set("membership", "primary");
    if (filters.status) params.set("status", filters.status);
    try {
      const res = await fetch(apiUrl(`/v1/employees/export?${params}`), {
        credentials: "include",
      });
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const name =
        filenameFromContentDisposition(
          res.headers.get("content-disposition"),
        ) ?? "employees.csv";
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setFailed(true);
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={download}
        disabled={exporting}
        className="min-h-11 rounded-input border border-border px-4 text-sm"
      >
        {exporting ? t("exporting") : t("exportCsv")}
      </button>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t("exportError")}
        </p>
      )}
    </>
  );
}
