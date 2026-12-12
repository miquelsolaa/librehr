"use client";

import { useTranslations } from "next-intl";
import { Button } from "@librehr/ui";
import type { BulkUploadState } from "./use-bulk-upload";

/** The "bulk payslips" tab: dry run, upload and the match report. */
export function BulkUploadPanel({ bulk }: { bulk: BulkUploadState }) {
  const t = useTranslations("documents");
  const { bulkFiles, setBulkFiles, bulkReport, bulkProcessing, runBulkUpload } =
    bulk;

  return (
    <div className="max-w-3xl rounded-card border border-border bg-surface p-6 space-y-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">
          {t("bulkUploadTitle")}
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          {t("bulkUploadDesc")}
        </p>
      </div>

      <div>
        <input
          type="file"
          multiple
          accept="application/pdf,.pdf"
          aria-label={t("bulkUploadTitle")}
          onChange={(e) => setBulkFiles(Array.from(e.target.files ?? []))}
          className="w-full text-sm file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-primary file:text-primary-foreground hover:file:bg-primary/90"
        />
        <p className="text-xs text-muted-foreground mt-1">
          {t("bulkFilesSelected", { count: bulkFiles.length })}
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Button
          variant="outline"
          onClick={() => void runBulkUpload(true)}
          disabled={bulkProcessing || bulkFiles.length === 0}
        >
          {t("bulkDryRun")}
        </Button>
        <Button
          onClick={() => void runBulkUpload(false)}
          disabled={bulkProcessing || bulkFiles.length === 0}
        >
          {t("processUpload")}
        </Button>
      </div>

      {bulkReport && (
        <div className="space-y-4 pt-4 border-t border-border">
          <div className="flex items-center gap-4 text-sm">
            <div>
              {t("bulkTotalFiles")}:{" "}
              <span className="font-semibold">{bulkReport.totalFiles}</span>
            </div>
            <div className="text-success font-medium">
              {t("matched")}: {bulkReport.matchedCount}
            </div>
            <div className="text-danger font-medium">
              {t("unmatched")}: {bulkReport.unmatchedCount}
            </div>
          </div>

          <div className="overflow-x-auto rounded-sm border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface font-medium text-muted-foreground uppercase border-b border-border">
                <tr>
                  <th className="px-3 py-2">{t("colFilename")}</th>
                  <th className="px-3 py-2">{t("colMatchedEmployee")}</th>
                  <th className="px-3 py-2">{t("colPeriod")}</th>
                  <th className="px-3 py-2">{t("matchStatus")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {bulkReport.matches.map((m, idx) => (
                  // Rows have no id and a filename can repeat: the key is
                  // the filename with its position among its duplicates.
                  <tr
                    key={`${m.filename}:${
                      bulkReport.matches
                        .slice(0, idx)
                        .filter((other) => other.filename === m.filename).length
                    }`}
                    className="hover:bg-surface"
                  >
                    <td className="px-3 py-2 font-mono">{m.filename}</td>
                    <td className="px-3 py-2">{m.employeeName ?? "—"}</td>
                    <td className="px-3 py-2">{m.periodYearMonth ?? "—"}</td>
                    <td className="px-3 py-2">
                      <span
                        title={
                          m.status === "rejected"
                            ? t("rejectedHint")
                            : undefined
                        }
                        className={`inline-flex px-1.5 py-0.5 rounded-sm text-xs font-medium ${
                          m.status === "matched"
                            ? "bg-success/10 text-success"
                            : "bg-danger/10 text-danger"
                        }`}
                      >
                        {m.status === "matched"
                          ? t("matched")
                          : m.status === "rejected"
                            ? t("rejected")
                            : t("unmatched")}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
