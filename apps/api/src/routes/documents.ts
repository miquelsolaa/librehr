import crypto from "node:crypto";
import { Hono } from "hono";
import { every } from "hono/combine";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateDocumentRequestSchema,
  BulkPayslipUploadRequestSchema,
  CreateDocumentTemplateSchema,
  RenderDocumentTemplateRequestSchema,
  ListDocumentsQuerySchema,
  ListDocumentTemplatesQuerySchema,
} from "@librehr/contracts";
import {
  sanitizeDocumentFilename,
  matchBulkPayslips,
  rejectBulkPayslips,
  renderDocumentTemplate,
} from "@librehr/core";
import {
  withTenant,
  DocumentRepository,
  EmployeeRepository,
  OrganizationRepository,
  AuditRepository,
  decryptEnvelope,
  type TenantTx,
} from "@librehr/db";
import {
  discardStoredDocuments,
  recordStoredDocuments,
  storeEncryptedDocument,
} from "../lib/document-storage.js";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { businessToday } from "../lib/business-date.js";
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
import type { MailPort } from "../ports/mail.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import {
  requireDepartmentInTenant,
  requireEmployeeInTenant,
  requireLocationInTenant,
} from "../lib/tenant-refs.js";
import { requireAuth } from "../middleware/auth.js";
import { can, permissionScope, roleContext } from "../policies/can.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";
import {
  canListDocument,
  canReadDocument,
  documentListVisibility,
  isInDocumentAudience,
} from "../policies/documents.js";
import type { StoragePort } from "../ports/storage.js";
import type { MalwareScannerPort } from "../ports/malware-scanner.js";
import {
  assertUploadClean,
  rejectInfectedUploads,
} from "../lib/document-scan.js";
import type { RateLimitStore } from "../lib/rate-limit-store.js";
import {
  createDocumentRateLimiters,
  type DocumentRateLimits,
} from "./document-rate-limits.js";

export interface DocumentRouteOptions {
  /** Shared store of the rate limits. */
  rateLimitStore: RateLimitStore;
  /** TRUST_PROXY: reverse-proxy hops whose X-Forwarded-For entries are trusted. */
  trustProxy?: number | undefined;
  /** Overrides of DEFAULT_DOCUMENT_RATE_LIMITS (tests). */
  rateLimits?: Partial<DocumentRateLimits> | undefined;
  /** DOC-004: scans each file before it is accepted. */
  malwareScanner: MalwareScannerPort;
  /** NOT-001 (b): mail to the employee a document is uploaded for. */
  mailPort?: MailPort | undefined;
  /** Absolute links in emails; without it no email is sent. */
  appUrl?: string | undefined;
}

/** The JSON shape of a document: dates as ISO strings. */
function serializeDocument<T extends { createdAt: Date; updatedAt: Date }>(
  document: T,
): Omit<T, "createdAt" | "updatedAt"> & {
  createdAt: string;
  updatedAt: string;
} {
  return {
    ...document,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
}

export function createDocumentRoutes(
  sql: Sql,
  storagePort: StoragePort,
  options: DocumentRouteOptions,
) {
  const router = new Hono();
  const limit = createDocumentRateLimiters(options.rateLimitStore, {
    trustProxy: options.trustProxy,
    limits: options.rateLimits,
  });
  // requireAuth, then the per-user limit: the limit runs before the body
  // is read or any permission is checked.
  const auth = {
    upload: every(requireAuth, limit.upload),
    download: every(requireAuth, limit.download),
    bulkPayslips: every(requireAuth, limit.bulkPayslips),
    render: every(requireAuth, limit.render),
  };
  const docRepo = new DocumentRepository();
  const empRepo = new EmployeeRepository();
  const orgRepo = new OrganizationRepository();
  const auditRepo = new AuditRepository();

  // 1. GET /documents - List accessible documents
  router.get("/documents", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { employeeId, category, isCompanyWide } = parseQuery(
      c,
      ListDocumentsQuerySchema,
    );

    const docs = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const ctx = await resolvePolicyContext(c, tx);

        // DOC-003: asking for someone else's folder needs organization scope.
        const orgWide =
          permissionScope(ctx, "document.read") === "organization" ||
          permissionScope(ctx, "document.write") === "organization";
        if (employeeId && !orgWide && employeeId !== ctx.employeeId) {
          return "FORBIDDEN";
        }

        // Without organization scope, the personal folder is always your own.
        const folder = orgWide ? employeeId : ctx.employeeId;
        if (!orgWide && !folder && !isCompanyWide) return [];

        const results = await docRepo.list(tx, {
          employeeId: isCompanyWide ? undefined : folder,
          category,
          isCompanyWide,
          // DOC-003 in the query, so documents the caller may not see are
          // never loaded.
          visibility: documentListVisibility(ctx),
        });

        // The policy stays the authority: the query filter only narrows.
        return results.filter((doc) => canListDocument(ctx, doc));
      },
    );

    if (docs === "FORBIDDEN") {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Employees can only view their own documents",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    return c.json(
      docs.map((d) => ({
        ...d,
        createdAt: d.createdAt.toISOString(),
        updatedAt: d.updatedAt.toISOString(),
      })),
    );
  });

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

  // 4. DELETE /documents/:id - Delete a document
  router.delete("/documents/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id } = parseParams(c, IdParamSchema, {
      detail: "Document not found",
    });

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
          detail: "Insufficient permissions to delete documents",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const deleted = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        // DOC-001: soft delete. Rows, versions and stored files are kept for
        // the retention job (ADM-005); a deleted or unknown id is a 404.
        const existing = await docRepo.findById(tx, id);
        if (!existing) return false;
        if (!(await docRepo.softDelete(tx, id))) return false;

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.delete",
          resourceType: "document",
          resourceId: id,
          metadata: {
            employeeId: existing.employeeId,
            category: existing.category,
          },
        });
        return true;
      },
    );

    if (!deleted) {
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

    return c.json({ success: true });
  });

  // 5. POST /documents/payslips/bulk - Bulk payslip matcher and upload (DOC-005)
  router.post("/documents/payslips/bulk", auth.bulkPayslips, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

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
          await docRepo.createDocument(tx, document);
        }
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

  // DOC-006: Acknowledge document policy / read receipt
  router.post("/documents/:id/acknowledge", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: documentId } = parseParams(c, IdParamSchema, {
      detail: "Document not found",
    });

    const ack = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const emp = await empRepo.findByUserId(tx, user.id);
        if (!emp) return null;

        // DOC-006: you acknowledge for yourself only, and only documents
        // addressed to you (your audience or your own folder).
        const doc = await docRepo.findById(tx, documentId);
        if (!doc) throw new NotFoundError({ detail: "Document not found" });
        const ctx = await resolvePolicyContext(c, tx);
        const addressedToMe =
          doc.employeeId === null
            ? isInDocumentAudience(ctx, doc)
            : doc.employeeId === emp.id;
        if (!addressedToMe) {
          throw new ForbiddenError({
            detail: "This document is not addressed to you",
          });
        }

        const res = await docRepo.acknowledge(tx, documentId, emp.id);

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document.acknowledged",
          resourceType: "document",
          resourceId: documentId,
          metadata: { employeeId: emp.id, acknowledgedAt: res.acknowledgedAt },
        });

        return res;
      },
    );

    if (!ack) {
      const problem = createProblemDetails({
        status: 404,
        title: "Not Found",
        detail: "Employee profile not found for user",
        code: "EMPLOYEE_NOT_FOUND",
      });
      return c.json(problem, 404, {
        "Content-Type": "application/problem+json",
      });
    }

    return c.json({
      success: true,
      acknowledgedAt: ack.acknowledgedAt.toISOString(),
    });
  });

  router.get("/documents/:id/acknowledgements", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    const { id: documentId } = parseParams(c, IdParamSchema, {
      detail: "Document not found",
    });

    const acks = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const doc = await docRepo.findById(tx, documentId);
        if (!doc) throw new NotFoundError({ detail: "Document not found" });
        const ctx = await resolvePolicyContext(c, tx);
        const all = await docRepo.getAcknowledgements(tx, documentId);
        // HR/admin follow up on who has acknowledged; everyone else who can
        // read the document only sees their own receipt.
        if (permissionScope(ctx, "document.write") === "organization") {
          return all;
        }
        if (!canReadDocument(ctx, doc)) {
          throw new ForbiddenError({
            detail: "You cannot view acknowledgements for this document",
          });
        }
        return all.filter((a) => a.employeeId === ctx.employeeId);
      },
    );

    return c.json(acks);
  });

  // DOC-007: Document Templates & Merge Generation
  router.get("/documents/templates", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (!can(roleContext(user), "document.write")) {
      throw new ForbiddenError({
        detail: "You cannot view document templates",
      });
    }
    const { category } = parseQuery(c, ListDocumentTemplatesQuerySchema);

    const templates = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return docRepo.listTemplates(tx, category);
      },
    );

    return c.json(
      templates.map((t) => ({
        ...t,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
    );
  });

  router.post("/documents/templates", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    if (!can(roleContext(user), "document.write")) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Only administrators and HR can manage document templates",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const input = await parseJsonBody(c, CreateDocumentTemplateSchema, {
      detail: "Invalid document template payload",
    });

    const template = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const created = await docRepo.createTemplate(tx, {
          name: input.name,
          category: input.category,
          description: input.description,
          content: input.content,
          createdById: user.id,
        });

        await auditRepo.log(tx, {
          actorId: user.id,
          action: "document_template.created",
          resourceType: "document_templates",
          resourceId: created.id,
          // The template name is free text; the id identifies it.
          metadata: { category: created.category },
        });

        return created;
      },
    );

    return c.json({
      ...template,
      createdAt: template.createdAt.toISOString(),
      updatedAt: template.updatedAt.toISOString(),
    });
  });

  router.post("/documents/templates/:id/render", auth.render, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    // DOC-007: rendering merges another person's personal data (address,
    // email) and can file the result in their folder, so it is an HR/admin
    // document write on that employee.
    if (
      permissionScope(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "document.write",
      ) === null
    ) {
      throw new ForbiddenError({
        detail: "Only HR and administrators can render document templates",
      });
    }
    const { id: templateId } = parseParams(c, IdParamSchema, {
      detail: "The requested document template does not exist",
      code: "TEMPLATE_NOT_FOUND",
    });
    const input = await parseJsonBody(c, RenderDocumentTemplateRequestSchema, {
      detail: "Invalid render request payload",
    });

    const result = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const template = await docRepo.getTemplateById(tx, templateId);
        if (!template) return "TEMPLATE_NOT_FOUND";

        const emp = await empRepo.findById(tx, input.employeeId);
        if (!emp) return "EMPLOYEE_NOT_FOUND";
        if (
          !canOnEmployee(
            await resolvePolicyContext(c, tx),
            "document.write",
            emp,
          )
        ) {
          throw new ForbiddenError({
            detail: "This employee is outside your access scope",
          });
        }

        const org = await orgRepo.findById(tx, user.organizationId);

        const empContext: {
          name: string;
          firstName: string;
          lastName: string;
          email: string;
          department?: string;
          jobTitle?: string;
          hireDate?: string;
          address?: string;
        } = {
          name: `${emp.firstName} ${emp.lastName}`,
          firstName: emp.firstName,
          lastName: emp.lastName,
          email: emp.email,
          ...(emp.departmentName ? { department: emp.departmentName } : {}),
          ...(emp.jobTitle ? { jobTitle: emp.jobTitle } : {}),
          ...(emp.startDate ? { hireDate: emp.startDate } : {}),
          ...(emp.address ? { address: emp.address } : {}),
        };

        const rendered = renderDocumentTemplate(
          template.content,
          {
            employee: empContext,
            organization: {
              name: org?.name ?? "LibreHR",
            },
            currentDate: await businessToday(c, tx, emp.locationId),
            ...(input.customFields
              ? {
                  custom: input.customFields as Record<string, string | number>,
                }
              : {}),
          },
          "[N/A]",
        );

        return {
          renderedContent: rendered,
          // What saving needs; the file itself is stored after this
          // transaction has ended.
          save: input.saveAsDocument
            ? {
                employeeId: emp.id,
                category: template.category,
                title:
                  input.title ??
                  `${template.name} - ${emp.firstName} ${emp.lastName}`,
                sanitizedName: template.name
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]/g, "_"),
              }
            : null,
        };
      },
    );

    if (result === "TEMPLATE_NOT_FOUND") {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Template Not Found",
          detail: "The requested document template does not exist",
          code: "TEMPLATE_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    if (result === "EMPLOYEE_NOT_FOUND") {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Employee Not Found",
          detail: "Target employee does not exist",
          code: "EMPLOYEE_NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }

    const { renderedContent, save } = result;
    if (!save) return c.json({ renderedContent });

    // Stored with no transaction open, then recorded; a failed insert
    // removes the stored file.
    const renderedBuffer = Buffer.from(renderedContent, "utf-8");
    const storageKey = `orgs/${user.organizationId}/docs/${crypto.randomUUID()}-${save.sanitizedName}.txt`;
    const sha256Hash = await storeEncryptedDocument(
      storagePort,
      storageKey,
      renderedBuffer,
    );
    const document = await recordStoredDocuments(
      storagePort,
      [storageKey],
      () =>
        withTenant(
          sql,
          { organizationId: user.organizationId, userId: user.id },
          (tx) =>
            docRepo.createDocument(tx, {
              employeeId: save.employeeId,
              title: save.title,
              category: save.category,
              audienceType: "individual",
              createdById: user.id,
              filename: `${save.sanitizedName}.txt`,
              mimeType: "text/plain",
              sizeBytes: renderedBuffer.length,
              sha256Hash,
              storageKey,
            }),
        ),
    );

    return c.json({ renderedContent, documentId: document.id });
  });

  router.delete("/documents/templates/:id", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    if (!can(roleContext(user), "document.write")) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Only administrators can delete document templates",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }

    const { id: templateId } = parseParams(c, IdParamSchema, {
      detail: "Template not found",
      code: "TEMPLATE_NOT_FOUND",
    });

    await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        await docRepo.deleteTemplate(tx, templateId);
      },
    );

    return c.json({ success: true });
  });

  return router;
}
