// POST /documents (DOC-001, DOC-002, DOC-004): split from documents.ts to keep files small.
import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  CreateDocumentRequestSchema,
} from "@librehr/contracts";
import { withTenant, type TenantTx } from "@librehr/db";
import {
  discardStoredDocuments,
  storeEncryptedDocument,
} from "../lib/document-storage.js";
import { decodeDocumentUpload } from "../lib/document-upload.js";
import {
  isUniqueViolation,
  readIdempotencyKey,
} from "../lib/upload-idempotency.js";
import { deliverNotices } from "../lib/notice-mail.js";
import {
  notifyDocumentEmployee,
  type OutboundNotice,
} from "../lib/personal-notice-dispatch.js";
import { parseJsonBody } from "../lib/validate.js";
import {
  requireDepartmentInTenant,
  requireEmployeeInTenant,
  requireLocationInTenant,
} from "../lib/tenant-refs.js";
import { can } from "../policies/can.js";
import { assertUploadClean } from "../lib/document-scan.js";
import { serializeDocument, type DocumentRouteDeps } from "./documents-deps.js";
export function registerDocumentUploadRoute(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, storagePort, options, auth, docRepo, auditRepo } = deps;
  // 2. POST /documents - Upload a document (DOC-001, DOC-002, DOC-004)
  router.post("/documents", auth.upload, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "document.write",
      { organizationId: user.organizationId },
    );

    if (!allowed) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Insufficient permissions to upload documents",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const idem = readIdempotencyKey(c.req.header("Idempotency-Key"));
    if (!idem.ok) {
      return c.json(
        createProblemDetails({
          status: 400,
          title: "Bad Request",
          detail:
            "Idempotency-Key must be 8 to 128 letters, digits, dots, colons, underscores or hyphens",
          code: "INVALID_IDEMPOTENCY_KEY",
        }),
        400,
        { "Content-Type": "application/problem+json" },
      );
    }

    const data = await parseJsonBody(c, CreateDocumentRequestSchema, {
      status: 422,
      detail: "Invalid document payload",
    });

    // A replay of a key this uploader already used returns the document it
    // created: no second file, audit entry or notice.
    if (idem.key !== null) {
      const prior = await withTenant(
        sql,
        { organizationId: user.organizationId, userId: user.id },
        (tx) => docRepo.findByIdempotencyKey(tx, user.id, idem.key!),
      );
      if (prior) return c.json(serializeDocument(prior), 200);
    }

    const upload = decodeDocumentUpload(data);
    if (!upload.ok) {
      return c.json(
        createProblemDetails({
          status: upload.status,
          title: upload.title,
          detail: upload.detail,
          code: upload.code,
        }),
        upload.status,
        { "Content-Type": "application/problem+json" },
      );
    }
    const { bytes: fileBuffer, sanitizedFilename } = upload;
    // DOC-004: a flagged file is audited and refused before it is stored.
    await assertUploadClean(sql, user, options.malwareScanner, fileBuffer);

    const tenant = { organizationId: user.organizationId, userId: user.id };
    const requireTargets = async (tx: TenantTx) => {
      if (data.employeeId) await requireEmployeeInTenant(tx, data.employeeId);
      if (data.targetDepartmentId)
        await requireDepartmentInTenant(tx, data.targetDepartmentId);
      if (data.targetLocationId)
        await requireLocationInTenant(tx, data.targetLocationId);
    };
    // Tenancy: targets are checked before the file is written, so a foreign
    // or unknown id stores nothing.
    await withTenant(sql, tenant, requireTargets);

    // Encrypted and stored with no transaction open: a pooled connection is
    // not held during encryption and the storage write.
    const storageKey = `orgs/${user.organizationId}/docs/${crypto.randomUUID()}-${sanitizedFilename}`;
    const sha256Hash = await storeEncryptedDocument(
      storagePort,
      storageKey,
      fileBuffer,
    );

    // NOT-001 (b): only an individual upload notifies anyone. Company, department
    // and location documents notify nobody (not done in this batch).
    let outbound: OutboundNotice[] = [];
    const runCreate = () =>
      withTenant(sql, tenant, async (tx) => {
        // Checked again: a target may have gone while the file was stored.
        await requireTargets(tx);

        const created = await docRepo.createDocument(tx, {
          employeeId: data.employeeId,
          title: data.title,
          category: data.category,
          description: data.description,
          audienceType: data.audienceType,
          targetDepartmentId: data.targetDepartmentId,
          targetLocationId: data.targetLocationId,
          createdById: user.id,
          filename: sanitizedFilename,
          mimeType: upload.mimeType,
          sizeBytes: fileBuffer.length,
          sha256Hash,
          storageKey,
          idempotencyKey: idem.key,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.create",
          resourceType: "document",
          resourceId: created.id,
          // Ids and the category only: titles and filenames are free text
          // (they can name a person or a condition), and audit rows are read
          // by external auditors and cannot be erased.
          metadata: {
            employeeId: created.employeeId,
            category: created.category,
          },
        });

        if (data.audienceType === "individual" && data.employeeId) {
          outbound = await notifyDocumentEmployee(tx, {
            organizationId: user.organizationId,
            employeeId: data.employeeId,
            appUrl: options.appUrl,
          });
        }

        return created;
      });
    let document;
    try {
      document = await runCreate();
    } catch (err) {
      // Nothing was committed, so the stored file belongs to no document.
      await discardStoredDocuments(storagePort, [storageKey]);
      // Two requests with one key raced: the other one's row won the unique
      // index. Return the winner's document.
      if (idem.key === null || !isUniqueViolation(err)) throw err;
      const winner = await withTenant(sql, tenant, (tx) =>
        docRepo.findByIdempotencyKey(tx, user.id, idem.key!),
      );
      if (!winner) throw err;
      return c.json(serializeDocument(winner), 200);
    }

    await deliverNotices(options.mailPort, outbound);

    return c.json(serializeDocument(document), 201);
  });
}
