// DOC-006 acknowledgement routes: split from documents.ts to keep files small.
import type { Hono } from "hono";
import { type AuthUser, createProblemDetails } from "@librehr/contracts";
import { withTenant } from "@librehr/db";
import { ForbiddenError, NotFoundError } from "../errors/index.js";
import { IdParamSchema, parseParams } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { permissionScope } from "../policies/can.js";
import { resolvePolicyContext } from "../policies/context.js";
import {
  canReadDocument,
  isInDocumentAudience,
} from "../policies/documents.js";
import type { DocumentRouteDeps } from "./documents-deps.js";
export function registerAcknowledgementRoutes(
  router: Hono,
  deps: DocumentRouteDeps,
) {
  const { sql, docRepo, empRepo, auditRepo } = deps;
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
}
