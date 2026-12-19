"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import {
  mergeBulkPayslipReports,
  planBulkPayslipBatches,
  precheckDocumentFile,
  type BulkPayslipMatchItem,
  type BulkPayslipReport,
} from "@librehr/contracts";
import { getStoredSession } from "@/lib/auth";
import { getApiClient } from "@/lib/api-client";
import { readFileAsBase64, uploadErrorKey } from "@/lib/document-upload";
import type { DocumentMessages } from "./document-messages";

/**
 * Bulk payslip upload (DOC-005). `onPublished` runs when payslips were
 * stored; its argument says whether every file was accepted.
 */
export function useBulkUpload({
  setSuccessMsg,
  setErrorMsg,
  onPublished,
}: DocumentMessages & { onPublished: (complete: boolean) => void }) {
  const t = useTranslations("documents");
  const [bulkFiles, setBulkFiles] = React.useState<File[]>([]);
  const [bulkReport, setBulkReport] = React.useState<BulkPayslipReport | null>(
    null,
  );
  const [bulkProcessing, setBulkProcessing] = React.useState(false);

  // DOC-005: files the client refuses are reported as rejected rows; the
  // rest go out in batches below the API's file-count and body limits.
  const runBulkUpload = async (dryRun: boolean) => {
    if (bulkFiles.length === 0) return;
    const session = getStoredSession();
    if (!session) {
      setErrorMsg(t("signInRequired"));
      return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);
    const rejected: BulkPayslipMatchItem[] = [];
    const accepted: { file: File; mimeType: string }[] = [];
    for (const file of bulkFiles) {
      const precheck = precheckDocumentFile(file);
      if (precheck.ok) accepted.push({ file, mimeType: precheck.mimeType });
      else
        rejected.push({
          filename: file.name,
          matchedEmployeeId: null,
          status: "rejected",
        });
    }
    const local: BulkPayslipReport = {
      totalFiles: rejected.length,
      matchedCount: 0,
      unmatchedCount: rejected.length,
      matches: rejected,
    };

    if (accepted.length === 0) {
      setBulkReport(local);
      return;
    }

    const reports: BulkPayslipReport[] = [];
    try {
      setBulkProcessing(true);
      const batches = planBulkPayslipBatches(
        accepted.map((a) => ({
          ...a,
          name: a.file.name,
          size: a.file.size,
          type: a.mimeType,
        })),
      );
      const client = getApiClient();
      for (const batch of batches) {
        const files = await Promise.all(
          batch.map(async ({ file, mimeType }) => ({
            filename: file.name,
            fileDataBase64: await readFileAsBase64(file),
            mimeType,
          })),
        );
        reports.push(await client.uploadBulkPayslips({ files, dryRun }));
      }
      const report = mergeBulkPayslipReports([...reports, local]);
      setBulkReport(report);
      if (!dryRun) {
        setSuccessMsg(t("bulkSuccess", { count: report.matchedCount }));
        onPublished(rejected.length === 0);
      }
    } catch (err) {
      const reason = uploadErrorKey(err);
      const published = reports.reduce((n, r) => n + r.matchedCount, 0);
      if (reports.length > 0) {
        setBulkReport(mergeBulkPayslipReports([...reports, local]));
      }
      setErrorMsg(
        !dryRun && published > 0
          ? t("bulkPartialError", { count: published })
          : t(reason ?? "bulkError"),
      );
      if (!dryRun && published > 0) onPublished(false);
    } finally {
      setBulkProcessing(false);
    }
  };

  return { bulkFiles, setBulkFiles, bulkReport, bulkProcessing, runBulkUpload };
}

export type BulkUploadState = ReturnType<typeof useBulkUpload>;
