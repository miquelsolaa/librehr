// DOC-007 template render route: split from documents.ts to keep files small.
import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  type AuthUser,
  createProblemDetails,
  RenderDocumentTemplateRequestSchema,
} from "@librehr/contracts";
import { renderDocumentTemplate } from "@librehr/core";
import { withTenant } from "@librehr/db";
import {
  recordStoredDocuments,
  storeEncryptedDocument,
} from "../lib/document-storage.js";
import { ForbiddenError } from "../errors/index.js";
import { businessToday } from "../lib/business-date.js";
import { IdParamSchema, parseJsonBody, parseParams } from "../lib/validate.js";
import { permissionScope } from "../policies/can.js";
import { canOnEmployee, resolvePolicyContext } from "../policies/context.js";
import type { DocumentRouteDeps } from "./documents-deps.js";
export function registerTemplateRenderRoute(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, storagePort, auth, docRepo, empRepo, orgRepo } = deps;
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
}
