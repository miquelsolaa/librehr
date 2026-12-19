// POST /documents/payslips/bulk (DOC-005): split from documents.ts to keep files small.
import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  createProblemDetails,
  BulkPayslipUploadRequestSchema,
} from "@librehr/contracts";
import {
  sanitizeDocumentFilename,
  matchBulkPayslips,
  rejectBulkPayslips,
} from "@librehr/core";
import { withTenant, type DocumentRepository } from "@librehr/db";
import {
  recordStoredDocuments,
  storeEncryptedDocument,
} from "../lib/document-storage.js";
import { decodeDocumentUpload } from "../lib/document-upload.js";
import { parseJsonBody } from "../lib/validate.js";
import { can, roleContext } from "../policies/can.js";
import { rejectInfectedUploads } from "../lib/document-scan.js";
import type { DocumentRouteDeps } from "./documents-deps.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";
import { notifyDocumentEmployees } from "../lib/personal-notice-dispatch.js";
export function registerBulkPayslipsRoute(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, storagePort, options, auth, docRepo, empRepo, auditRepo } = deps;
  // 5. POST /documents/payslips/bulk - Bulk payslip matcher and upload (DOC-005)
  router.post("/documents/payslips/bulk", auth.bulkPayslips, async (c) => {
    const user = c.get("user");

    if (!can(roleContext(user), "document.write")) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail:
            "Bulk payslip upload requires organization-wide document access",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const input = await parseJsonBody(c, BulkPayslipUploadRequestSchema, {
      status: 422,
      detail: "Invalid bulk payslip payload",
    });

    const { files, dryRun } = input;
    // Every file goes through the single-upload rules (DOC-004); a failing
    // file is reported as rejected and never stored (DOC-005).
    const uploads = await rejectInfectedUploads(
      sql,
      user,
      options.malwareScanner,
      files.map((f) => decodeDocumentUpload(f)),
    );

    const tenant = { organizationId: user.organizationId, userId: user.id };
    const report = await withTenant(sql, tenant, async (tx) => {
      const employeeTargets = await empRepo.listPayslipMatchTargets(tx);
      return rejectBulkPayslips(
        matchBulkPayslips(
          files.map((f) => f.filename),
          employeeTargets,
        ),
        new Map(
          [...uploads.entries()].flatMap(([i, u]) =>
            u.ok ? [] : [[i, u.detail] as const],
          ),
        ),
      );
    });
    if (dryRun) return c.json(report);

    // Files are encrypted and stored one by one with no transaction open;
    // their metadata is then inserted in one short transaction. If storing or
    // inserting fails, every file stored by this request is removed.
    const stored: Parameters<DocumentRepository["createDocument"]>[1][] = [];
    // Filled as files are stored and read when the cleanup runs, so it
    // covers the files stored before a failure.
    const storedKeys: string[] = [];
    await recordStoredDocuments(storagePort, storedKeys, async () => {
      for (const [i, match] of report.matches.entries()) {
        const fileObj = uploads[i];
        if (
          match.status !== "matched" ||
          !match.matchedEmployeeId ||
          !fileObj?.ok
        ) {
          continue;
        }
        // The client names the file; never let it pick the path.
        const safeFilename = sanitizeDocumentFilename(match.filename);
        // Each publication is a separate document, even with the same filename.
        const storageKey = `orgs/${user.organizationId}/payslips/${match.matchedEmployeeId}/${match.periodYearMonth ?? "general"}-${crypto.randomUUID()}-${safeFilename}`;
        // Listed first: a put that fails midway may still have written.
        storedKeys.push(storageKey);
        const sha256Hash = await storeEncryptedDocument(
          storagePort,
          storageKey,
          fileObj.bytes,
        );
        stored.push({
          employeeId: match.matchedEmployeeId,
          title: `Payslip ${match.periodYearMonth ?? ""}`.trim(),
          category: "payslips",
          description: `Bulk uploaded payslip for ${match.periodYearMonth ?? "period"}`,
          audienceType: "individual",
          createdById: user.id,
          filename: safeFilename,
          mimeType: fileObj.mimeType,
          sizeBytes: fileObj.bytes.length,
          sha256Hash,
          storageKey,
        });
      }
      await withTenant(sql, tenant, async (tx) => {
        for (const document of stored) {
          const created = await docRepo.createDocument(tx, document);
          await queueWebhookEvent(tx, "document.uploaded", {
            documentId: created.id,
            employeeId: created.employeeId,
            version: 1,
          });
        }
        // NOT-001 (b), DOC-005: one notice per employee, however many of
        // their payslips this upload carried.
        await notifyDocumentEmployees(tx, {
          organizationId: user.organizationId,
          employeeIds: stored.flatMap((document) =>
            document.employeeId ? [document.employeeId] : [],
          ),
          appUrl: options.appUrl,
        });
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.bulk_payslips_upload",
          resourceType: "document",
          resourceId: user.organizationId,
          metadata: {
            totalFiles: report.totalFiles,
            matchedCount: report.matchedCount,
            unmatchedCount: report.unmatchedCount,
          },
        });
      });
    });

    return c.json(report);
  });
}
