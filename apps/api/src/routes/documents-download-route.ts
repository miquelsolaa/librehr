// GET /documents/:id/download: split from documents.ts to keep files small.
import type { Hono } from "hono";
import { type AuthUser, createProblemDetails } from "@librehr/contracts";
import { withTenant, decryptEnvelope } from "@librehr/db";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { resolvePolicyContext } from "../policies/context.js";
import { canReadDocument } from "../policies/documents.js";
import type { DocumentRouteDeps } from "./documents-deps.js";
export function registerDocumentDownloadRoute(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, storagePort, auth, docRepo, auditRepo } = deps;
  // 3. GET /documents/:id/download - Download and decrypt document
  router.get("/documents/:id/download", auth.download, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Document not found",
    });

    const doc = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const found = await docRepo.findById(tx, id);
        if (!found) return null;

        // DOC-003: payslips, personal folders and audiences.
        if (!canReadDocument(await resolvePolicyContext(c, tx), found)) {
          return "FORBIDDEN";
        }

        // ADM-002: every document access is audited, with ids only.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.download",
          resourceType: "document",
          resourceId: found.id,
          metadata: {
            employeeId: found.employeeId,
            category: found.category,
            versionNumber: found.latestVersionNumber,
          },
        });

        return found;
      },
    );

    if (doc === "FORBIDDEN") {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Cannot access private documents of other employees",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    if (!doc) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "Document not found",
          code: "NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    const encryptedData = await storagePort.get(doc.latestStorageKey);
    if (!encryptedData) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not Found",
          detail: "File storage asset not found",
          code: "FILE_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    let originalBuffer: Buffer;
    try {
      const decryptedBase64 = decryptEnvelope(encryptedData.toString("utf-8"));
      originalBuffer = Buffer.from(decryptedBase64, "base64");
    } catch {
      return c.json(
        createProblemDetails({
          status: 500,
          title: "Internal Server Error",
          detail: "Failed to decrypt document",
          code: "DECRYPTION_ERROR",
        }),
        500,
        { "Content-Type": "application/problem+json" },
      );
    }

    c.header("Cache-Control", "no-store");
    return c.json({
      id: doc.id,
      filename: doc.latestFilename,
      mimeType: doc.latestMimeType,
      sizeBytes: doc.latestSizeBytes,
      fileDataBase64: originalBuffer.toString("base64"),
    });
  });
}
