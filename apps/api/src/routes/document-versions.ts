import crypto from "node:crypto";
import { Hono, type Context } from "hono";
import { every } from "hono/combine";
import type { Sql } from "postgres";
import {
  type AuthUser,
  DocumentVersionParamsSchema,
  ReplaceDocumentRequestSchema,
} from "@librehr/contracts";
import {
  AuditRepository,
  DocumentRepository,
  DocumentVersionRepository,
  decryptEnvelope,
  withTenant,
  type DocumentRow,
  type TenantTx,
} from "@librehr/db";
import { AppError, ForbiddenError, NotFoundError } from "../errors/index.js";
import { assertUploadClean } from "../lib/document-scan.js";
import { decodeDocumentUpload } from "../lib/document-upload.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import {
  discardStoredDocuments,
  storeEncryptedDocument,
} from "../lib/document-storage.js";
import { logger } from "../middleware/logger.js";
import { requireAuth } from "../middleware/auth.js";
import { can, permissionScope, roleContext } from "../policies/can.js";
import { resolvePolicyContext } from "../policies/context.js";
import { canReadDocument } from "../policies/documents.js";
import type { StoragePort } from "../ports/storage.js";
import type { DocumentRouteOptions } from "./documents.js";
import { createDocumentRateLimiters } from "./document-rate-limits.js";

import { withUserTenant } from "../lib/with-user-tenant.js";
import { queueWebhookEvent } from "../lib/webhook-outbox.js";
const notFound = () => new NotFoundError({ detail: "Document not found" });

function userOf(c: Context): AuthUser {
  return c.get("user");
}

/**
 * DOC-001 "replace (versioned)". Replacing a document adds a version and
 * keeps the earlier ones (append-only); list and download keep returning the
 * newest. The version history and earlier files are for HR/admin
 * (organization-scoped `document.write`) who can also read the document.
 */
export function createDocumentVersionRoutes(
  sql: Sql,
  storagePort: StoragePort,
  options: DocumentRouteOptions,
) {
  const router = new Hono();
  // Same limiter names as the document routes: one shared budget per user.
  const limit = createDocumentRateLimiters(options.rateLimitStore, {
    trustProxy: options.trustProxy,
    limits: options.rateLimits,
  });
  const docRepo = new DocumentRepository();
  const versionRepo = new DocumentVersionRepository();
  const auditRepo = new AuditRepository();

  /** The live document when the caller may see its history, else throws. */
  async function documentWithHistory(
    c: Context,
    tx: TenantTx,
    id: string,
  ): Promise<DocumentRow> {
    const doc = await docRepo.findById(tx, id);
    if (!doc) throw notFound();
    const ctx = await resolvePolicyContext(c, tx);
    const hr = permissionScope(ctx, "document.write") === "organization";
    if (!hr || !canReadDocument(ctx, doc)) {
      throw new ForbiddenError({
        detail: "Only HR can see earlier versions of a document",
      });
    }
    return doc;
  }

  router.post(
    "/documents/:id/versions",
    every(requireAuth, limit.upload),
    async (c) => {
      const user = userOf(c);
      const { id } = parseParams(c, IdParamSchema, {
        detail: "Document not found",
      });
      if (!can(roleContext(user), "document.write")) {
        throw new ForbiddenError({
          detail: "Insufficient permissions to replace documents",
        });
      }
      const data = await parseJsonBody(c, ReplaceDocumentRequestSchema, {
        status: 422,
        detail: "Invalid document payload",
      });
      const upload = decodeDocumentUpload(data);
      if (!upload.ok) {
        const { status, title, code, detail } = upload;
        throw new AppError({ status, title, code, detail });
      }
      const tenant = { organizationId: user.organizationId, userId: user.id };
      await withTenant(sql, tenant, (tx) => documentWithHistory(c, tx, id));
      await assertUploadClean(sql, user, options.malwareScanner, upload.bytes);
      // Stored with no transaction open (DOC-004 storage rule): the row lock
      // on the document is taken only for the short metadata transaction.
      const storageKey = `orgs/${user.organizationId}/docs/${crypto.randomUUID()}`;
      const sha256Hash = await storeEncryptedDocument(
        storagePort,
        storageKey,
        upload.bytes,
      ).catch(async (error: unknown) => {
        // A failed put can still leave a partial or acknowledged-late object.
        await discardStoredDocuments(storagePort, [storageKey]);
        throw error;
      });

      const updated = await withTenant(sql, tenant, async (tx) => {
        // Checked again under the lock: the document may have been
        // deleted while the file was stored. The caller then gets a 404
        // and the stored file is removed.
        const versionNumber = await versionRepo.lockNextVersionNumber(tx, id);
        if (versionNumber === null) throw notFound();
        await versionRepo.addVersion(tx, {
          documentId: id,
          versionNumber,
          storageKey,
          filename: upload.sanitizedFilename,
          mimeType: upload.mimeType,
          sizeBytes: upload.bytes.length,
          sha256Hash,
          uploadedById: user.id,
        });
        const doc = await docRepo.findById(tx, id);
        if (!doc) throw notFound();
        // Ids and numbers only: filenames and titles can name a person.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.version_create",
          resourceType: "document",
          resourceId: id,
          metadata: {
            employeeId: doc.employeeId,
            category: doc.category,
            versionNumber,
          },
        });
        await queueWebhookEvent(tx, "document.uploaded", {
          documentId: id,
          employeeId: doc.employeeId,
          version: versionNumber,
        });
        return doc;
      }).catch(async (error: unknown) => {
        try {
          // A connection can drop after COMMIT. Check for a reference
          // before removing the object or a committed version could break.
          const referenced = await withTenant(sql, tenant, (tx) =>
            versionRepo.hasStorageKey(tx, id, storageKey),
          );
          if (!referenced)
            await discardStoredDocuments(storagePort, [storageKey]);
        } catch {
          logger.warn({
            msg: "Could not reconcile a failed document version write",
          });
        }
        throw error;
      });

      const { latestStorageKey: _key, deletedAt: _deleted, ...item } = updated;
      return c.json(
        {
          ...item,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
        },
        201,
      );
    },
  );

  router.get("/documents/:id/versions", requireAuth, async (c) => {
    const user = userOf(c);
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Document not found",
    });
    const versions = await withUserTenant(sql, user, async (tx) => {
      await documentWithHistory(c, tx, id);
      return versionRepo.listVersions(tx, id);
    });
    c.header("Cache-Control", "no-store");
    return c.json(
      versions.map((v) => ({ ...v, createdAt: v.createdAt.toISOString() })),
    );
  });

  router.get(
    "/documents/:id/versions/:versionNumber/download",
    every(requireAuth, limit.download),
    async (c) => {
      const user = userOf(c);
      const { id, versionNumber } = parseParams(
        c,
        DocumentVersionParamsSchema,
        { detail: "Document not found" },
      );
      const version = await withUserTenant(sql, user, async (tx) => {
        const doc = await documentWithHistory(c, tx, id);
        const found = await versionRepo.findVersion(tx, id, versionNumber);
        if (!found) throw notFound();
        // ADM-002: every document access is audited, with ids only.
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.download",
          resourceType: "document",
          resourceId: id,
          metadata: {
            employeeId: doc.employeeId,
            category: doc.category,
            versionNumber,
          },
        });
        return found;
      });

      const encrypted = await storagePort.get(version.storageKey);
      if (!encrypted) {
        throw new NotFoundError({
          code: "FILE_NOT_FOUND",
          detail: "File storage asset not found",
        });
      }
      let original: Buffer;
      try {
        original = Buffer.from(
          decryptEnvelope(encrypted.toString("utf-8")),
          "base64",
        );
      } catch {
        throw new AppError({
          status: 500,
          title: "Internal Server Error",
          code: "DECRYPTION_ERROR",
          detail: "Failed to decrypt document",
        });
      }
      c.header("Cache-Control", "no-store");
      return c.json({
        id,
        versionNumber: version.versionNumber,
        filename: version.filename,
        mimeType: version.mimeType,
        sizeBytes: version.sizeBytes,
        fileDataBase64: original.toString("base64"),
      });
    },
  );

  return router;
}
