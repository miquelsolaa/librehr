// DOC-007 template list, create and delete routes: split from documents.ts to keep files small.
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  CreateDocumentTemplateSchema,
  ListDocumentTemplatesQuerySchema,
} from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { ForbiddenError } from "../errors/index.js";
import {
  IdParamSchema,
  parseJsonBody,
  parseParams,
  parseQuery,
} from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can, roleContext } from "../policies/can.js";
import type { DocumentRouteDeps } from "./documents-deps.js";
export function registerTemplateListAndCreateRoutes(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, docRepo, auditRepo } = deps;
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
}

export function registerTemplateDeleteRoute(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, docRepo } = deps;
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
}
