import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  type AuthUser,
  createProblemDetails,
  CreateLocationRequestSchema,
  CreateLegalEntityRequestSchema,
} from "@librehr/contracts";
import { withTenant, LocationRepository, AuditRepository } from "@librehr/db";
import { parseJsonBody } from "../lib/validate.js";
import { requireAuth } from "../middleware/auth.js";
import { can } from "../policies/can.js";

export function createLocationRoutes(sql: Sql) {
  const router = new Hono();
  const locationRepo = new LocationRepository();
  const auditRepo = new AuditRepository();

  router.get("/org/locations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const list = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        return locationRepo.findMany(tx);
      },
    );

    return c.json(list);
  });

  router.get("/org/legal-entities", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (
      !can(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "org.read",
      )
    ) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Permission denied",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }
    const entities = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      (tx) => locationRepo.findLegalEntities(tx),
    );
    return c.json(entities.map(({ id, name }) => ({ id, name })));
  });

  router.post("/org/legal-entities", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;
    if (
      !can(
        {
          userId: user.id,
          organizationId: user.organizationId,
          role: user.role,
        },
        "org.write",
      )
    ) {
      return c.json(
        createProblemDetails({
          status: 403,
          title: "Forbidden",
          detail: "Permission denied",
          code: "FORBIDDEN",
        }),
        403,
        { "Content-Type": "application/problem+json" },
      );
    }
    const input = await parseJsonBody(c, CreateLegalEntityRequestSchema, {
      code: "VALIDATION_FAILED",
      detail: "Invalid legal entity details",
    });
    const entity = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const created = await locationRepo.createLegalEntity(tx, {
          name: input.name,
          taxId: input.cif,
          country: input.country,
        });
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "legal_entity.create",
          resourceType: "legal_entity",
          resourceId: created.id,
        });
        return created;
      },
    );
    return c.json({ id: entity.id, name: entity.name }, 201);
  });

  router.post("/org/locations", requireAuth, async (c) => {
    const user = (c.get as (key: string) => unknown)("user") as AuthUser;

    const allowed = can(
      {
        userId: user.id,
        organizationId: user.organizationId,
        role: user.role,
      },
      "org.write",
    );

    if (!allowed) {
      const problem = createProblemDetails({
        status: 403,
        title: "Forbidden",
        detail: "You do not have permission to create locations",
        code: "FORBIDDEN",
      });
      return c.json(problem, 403, {
        "Content-Type": "application/problem+json",
      });
    }

    const input = await parseJsonBody(c, CreateLocationRequestSchema, {
      code: "VALIDATION_FAILED",
    });

    const created = await withTenant(
      sql,
      { organizationId: user.organizationId, userId: user.id },
      async (tx) => {
        const entities = await locationRepo.findLegalEntities(tx);
        if (!entities.some((entity) => entity.id === input.legalEntityId))
          return null;
        const location = await locationRepo.create(tx, input);
        await auditRepo.log(tx, {
          actorId: user.id,
          action: "location.create",
          resourceType: "location",
          resourceId: location.id,
        });
        return location;
      },
    );

    if (!created) {
      return c.json(
        createProblemDetails({
          status: 404,
          title: "Not found",
          detail: "Legal entity not found",
          code: "NOT_FOUND",
        }),
        404,
        { "Content-Type": "application/problem+json" },
      );
    }
    return c.json(created, 201);
  });

  return router;
}
