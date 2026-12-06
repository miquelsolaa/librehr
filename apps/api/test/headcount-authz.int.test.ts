import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type Persona,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const DENIED = ["manager", "report", "peer", "auditor"] as const;
const PERIOD = "startDate=2030-01-01&endDate=2030-12-31";
const QUERY = `${PERIOD}&groupBy=department`;

describe("headcount reporting authorization (RPT-001, ORG-006)", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const [tenant, resources] of [
      [ctx.a, ctx.ra],
      [ctx.b, ctx.rb],
    ] as const) {
      await ctx.db.sql`
        UPDATE employees SET department_id = ${resources.departmentId}
        WHERE organization_id = ${tenant.orgId}`;
      await ctx.db.sql`
        INSERT INTO employments (organization_id, employee_id, job_title, start_date)
        SELECT organization_id, id, 'Fixture employee', '2029-01-01'
        FROM employees WHERE organization_id = ${tenant.orgId}`;
    }
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/reports/headcount",
    path: () => `/v1/reports/headcount?${QUERY}`,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body, c) => {
        expect(body).toMatchObject({
          headcount: {
            startingHeadcount: PERSONAS.length,
            endingHeadcount: PERSONAS.length,
          },
          breakdown: {
            rows: [{ id: c.ra.departmentId, headcount: PERSONAS.length }],
          },
        });
      },
    },
    crossTenant: [
      {
        label: "request scoped to A even when the query names B",
        request: (c) => ({
          path: `/v1/reports/headcount?${QUERY}&organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describe("GET /v1/reports/headcount/export", () => {
    const path = `/v1/reports/headcount/export?${QUERY}`;
    const request = (persona: Persona | null, url = path) =>
      ctx.app.request(url, { headers: persona ? as(ctx.a[persona]) : {} });

    it("requires authentication", async () => {
      expect((await request(null)).status).toBe(401);
    });

    it.each(DENIED)("refuses CSV access for %s", async (persona) => {
      const response = await request(persona);
      expect(response.status).toBe(403);
      expectNoLeak(await response.text(), tenantMarkers(ctx.b, ctx.rb));
    });

    it("exports only the caller's organization and audits that organization", async () => {
      const response = await request(
        "admin",
        `${path}&organizationId=${ctx.b.orgId}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/csv");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const csv = await response.text();
      const lines = csv.trimEnd().split("\r\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain(ctx.ra.departmentId);
      expectNoLeak(csv, tenantMarkers(ctx.b, ctx.rb));

      const audits = await ctx.db.sql`
        SELECT organization_id, actor_id FROM audit_log
        WHERE action = 'report.headcount_export'`;
      expect(audits).toEqual([
        { organization_id: ctx.a.orgId, actor_id: ctx.a.admin.id },
      ]);
    });
  });
});
