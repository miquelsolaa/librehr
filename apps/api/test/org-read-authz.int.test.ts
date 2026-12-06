import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ORG-001/006/007: organization reads use the caller's tenant.
describe("organization read authorization", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const tenant of [ctx.a, ctx.b]) {
      await ctx.db
        .sql`INSERT INTO legal_entities (organization_id, name, tax_id)
        VALUES (${tenant.orgId}, ${"Legal " + tenant.orgId}, ${"B00000000"})`;
      await ctx.db.sql`INSERT INTO org_groups (organization_id, kind, name)
        VALUES (${tenant.orgId}, 'project', ${"Group " + tenant.orgId})`;
    }
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  it("returns only A's seeded records when requests name B", async () => {
    for (const [path, included, excluded] of [
      ["/v1/org", ctx.a.orgId, ctx.b.orgId],
      ["/v1/org/locations", ctx.ra.locationId, ctx.rb.locationId],
      [
        "/v1/org/legal-entities",
        "Legal " + ctx.a.orgId,
        "Legal " + ctx.b.orgId,
      ],
      ["/v1/org/groups", "Group " + ctx.a.orgId, "Group " + ctx.b.orgId],
    ]) {
      const response = await ctx.app.request(
        `${path}?organizationId=${ctx.b.orgId}`,
        { headers: as(ctx.a.admin) },
      );
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain(included);
      expect(body).not.toContain(excluded);
    }
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/people/org-chart",
    path: () => "/v1/people/org-chart",
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body, c) => {
        expect(JSON.stringify(body)).toContain(c.a.report.employeeId);
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/people/org-chart?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees/org-chart",
    path: () => "/v1/employees/org-chart",
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body, c) => {
        expect(JSON.stringify(body)).toContain(c.a.report.employeeId);
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/employees/org-chart?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/org",
    path: () => "/v1/org",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c) => expect(body).toMatchObject({ id: c.a.orgId }),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({ path: `/v1/org?organizationId=${c.b.orgId}` }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/org/locations",
    path: () => "/v1/org/locations",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: c.ra.locationId }),
          ]),
        ),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/org/locations?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/org/legal-entities",
    path: () => "/v1/org/legal-entities",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "Legal " + c.a.orgId }),
          ]),
        ),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/org/legal-entities?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/org/groups",
    path: () => "/v1/org/groups",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: "Group " + c.a.orgId }),
          ]),
        ),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/org/groups?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });
});
