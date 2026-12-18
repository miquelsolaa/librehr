import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// ORG-003/007: organization writes require org.write and tenant-scoped references.
describe("organization writes authorization matrix", () => {
  let ctx: TwoTenantContext;
  let groupA: string;
  let groupB: string;
  let legalA: string;
  let legalB: string;
  let locationA: string;
  let locationB: string;
  const get = () => ctx;
  const roles = {
    allow: ["admin"] as const,
    deny: ["manager", "report", "peer", "auditor"] as const,
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const groups = await ctx.db.sql<{ id: string; organization_id: string }[]>`
      INSERT INTO org_groups (organization_id, kind, name)
      VALUES (${ctx.a.orgId}, 'area', 'Matrix area A'),
             (${ctx.b.orgId}, 'area', 'Matrix area B')
      RETURNING id, organization_id`;
    groupA = groups.find((row) => row.organization_id === ctx.a.orgId)!.id;
    groupB = groups.find((row) => row.organization_id === ctx.b.orgId)!.id;
    const entities = await ctx.db.sql<
      { id: string; organization_id: string }[]
    >`
      INSERT INTO legal_entities (organization_id, name, tax_id)
      VALUES (${ctx.a.orgId}, 'Matrix entity A', 'A12345678'),
             (${ctx.b.orgId}, 'Matrix entity B', 'B12345678')
      RETURNING id, organization_id`;
    legalA = entities.find((row) => row.organization_id === ctx.a.orgId)!.id;
    legalB = entities.find((row) => row.organization_id === ctx.b.orgId)!.id;
    const locations = await ctx.db.sql<
      { id: string; organization_id: string }[]
    >`
      INSERT INTO locations (organization_id, legal_entity_id, name, region, city)
      VALUES (${ctx.a.orgId}, ${legalA}, 'Matrix site A', 'CT', 'Girona'),
             (${ctx.b.orgId}, ${legalB}, 'Matrix site B', 'CT', 'Lleida')
      RETURNING id, organization_id`;
    locationA = locations.find(
      (row) => row.organization_id === ctx.a.orgId,
    )!.id;
    locationB = locations.find(
      (row) => row.organization_id === ctx.b.orgId,
    )!.id;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/org/groups",
    path: () => "/v1/org/groups",
    validBody: () => ({ kind: "project", name: `Project ${randomUUID()}` }),
    invalidBody: () => ({ kind: "project", name: "" }),
    malformedJson: true,
    ...roles,
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign parent",
        request: () => ({
          body: { kind: "project", name: "Foreign parent", parentId: groupB },
        }),
      },
      {
        label: "foreign department",
        request: (c) => ({
          body: {
            kind: "team",
            name: "Foreign department",
            departmentId: c.rb.departmentId,
          },
        }),
      },
      {
        label: "foreign lead",
        request: (c) => ({
          body: {
            kind: "project",
            name: "Foreign lead",
            leadEmployeeId: c.b.manager.employeeId,
          },
        }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/org/groups/:id",
    path: () => `/v1/org/groups/${groupA}`,
    validBody: () => ({ name: "Updated area A" }),
    invalidBody: () => ({}),
    malformedJson: true,
    ...roles,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign group",
        request: () => ({ path: `/v1/org/groups/${groupB}` }),
        verify: async (c) => {
          const [row] = await c.db.sql<
            { name: string }[]
          >`SELECT name FROM org_groups WHERE id = ${groupB}`;
          expect(row?.name).toBe("Matrix area B");
        },
      },
      {
        label: "foreign lead",
        request: (c) => ({ body: { leadEmployeeId: c.b.manager.employeeId } }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/org/groups/:id/archive",
    path: () => `/v1/org/groups/${groupA}/archive`,
    ...roles,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign group",
        request: () => ({ path: `/v1/org/groups/${groupB}/archive` }),
        verify: async (c) => {
          const [row] = await c.db.sql<
            { archived_at: Date | null }[]
          >`SELECT archived_at FROM org_groups WHERE id = ${groupB}`;
          expect(row?.archived_at).toBeNull();
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/org/locations",
    path: () => "/v1/org/locations",
    validBody: () => ({
      legalEntityId: legalA,
      name: "Matrix location",
      region: "CT",
      city: "Barcelona",
    }),
    invalidBody: () => ({
      legalEntityId: legalA,
      name: "",
      region: "CT",
      city: "Barcelona",
    }),
    malformedJson: true,
    ...roles,
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign legal entity",
        request: () => ({
          body: {
            legalEntityId: legalB,
            name: "Foreign location",
            region: "CT",
            city: "Barcelona",
          },
        }),
        verify: async (c) => {
          const rows = await c.db
            .sql`SELECT id FROM locations WHERE organization_id = ${c.a.orgId} AND legal_entity_id = ${legalB}`;
          expect(rows).toHaveLength(0);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/org/locations/:id",
    path: () => `/v1/org/locations/${locationA}`,
    validBody: () => ({ timezone: "Atlantic/Canary" }),
    invalidBody: () => ({ timezone: "Europe/Madird" }),
    malformedJson: true,
    ...roles,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign location",
        request: () => ({ path: `/v1/org/locations/${locationB}` }),
        verify: async (c) => {
          const [row] = await c.db.sql<
            { timezone: string }[]
          >`SELECT timezone FROM locations WHERE id = ${locationB}`;
          expect(row?.timezone).toBe("Europe/Madrid");
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/org/legal-entities",
    path: () => "/v1/org/legal-entities",
    validBody: () => ({ name: "Matrix entity", cif: "A12345678" }),
    invalidBody: () => ({ name: "", cif: "A12345678" }),
    malformedJson: true,
    ...roles,
    success: { status: 201 },
    crossTenant: [
      {
        label: "ignores a foreign organization id",
        request: (c) => ({
          body: {
            name: "Scoped entity",
            cif: "A12345678",
            organizationId: c.b.orgId,
          },
        }),
        expect: 201,
        verify: async (c) => {
          const rows = await c.db
            .sql`SELECT id FROM legal_entities WHERE organization_id = ${c.b.orgId} AND name = 'Scoped entity'`;
          expect(rows).toHaveLength(0);
        },
      },
    ],
  });
});
