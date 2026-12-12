import { Hono } from "hono";
import { every } from "hono/combine";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  ListDocumentsQuerySchema,
} from "@librehr/contracts";
import {
  withTenant,
  DocumentRepository,
  EmployeeRepository,
  OrganizationRepository,
  AuditRepository,
} from "@librehr/db";
import { IdParamSchema, parseParams, parseQuery } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can, permissionScope } from "../policies/can.js";
import { resolvePolicyContext } from "../policies/context.js";
import {
  canListDocument,
  documentListVisibility,
} from "../policies/documents.js";
import type { StoragePort } from "../ports/storage.js";
import { createDocumentRateLimiters } from "./document-rate-limits.js";
import {
  type DocumentRouteDeps,
  type DocumentRouteOptions,
} from "./documents-deps.js";
import { registerDocumentUploadRoute } from "./documents-upload-route.js";
import { registerDocumentDownloadRoute } from "./documents-download-route.js";
import { registerBulkPayslipsRoute } from "./documents-bulk-payslips-route.js";
import { registerAcknowledgementRoutes } from "./documents-acknowledgement-routes.js";
import {
  registerTemplateDeleteRoute,
  registerTemplateListAndCreateRoutes,
} from "./documents-template-routes.js";
import { registerTemplateRenderRoute } from "./documents-template-render-route.js";

export type { DocumentRouteOptions } from "./documents-deps.js";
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

  const deps: DocumentRouteDeps = {
    sql,
    storagePort,
    options,
    auth,
    docRepo,
    empRepo,
    orgRepo,
    auditRepo,
  };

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

  registerDocumentUploadRoute(router, deps);
  registerDocumentDownloadRoute(router, deps);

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

  registerBulkPayslipsRoute(router, deps);
  registerAcknowledgementRoutes(router, deps);
  registerTemplateListAndCreateRoutes(router, deps);
  registerTemplateRenderRoute(router, deps);
  registerTemplateDeleteRoute(router, deps);

  return router;
}
