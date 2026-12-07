import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-004/005: rosters and shift swaps must respect employee and tenant scope.
describe("shift access authorization", () => {
  let ctx: TwoTenantContext;
  let swapA: string;
  let swapB: string;
  const get = () => ctx;
  const dateQuery = "startDate=2030-04-01&endDate=2030-04-30";
  const assign = (
    employeeId: string,
    shiftTemplateId: string | null = null,
  ) => ({
    assignments: [{ employeeId, date: "2030-04-03", shiftTemplateId }],
  });

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const tenant of [ctx.a, ctx.b]) {
      await ctx.db.sql`
        INSERT INTO shift_assignments (organization_id, employee_id, date)
        VALUES (${tenant.orgId}, ${tenant.report.employeeId}, '2030-04-01'),
               (${tenant.orgId}, ${tenant.peer.employeeId}, '2030-04-01')`;
    }
    const [a] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO shift_swaps (organization_id, requester_id, target_employee_id, requester_date, target_date)
      VALUES (${ctx.a.orgId}, ${ctx.a.report.employeeId}, ${ctx.a.peer.employeeId}, '2030-04-01', '2030-04-02')
      RETURNING id`;
    const [b] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO shift_swaps (organization_id, requester_id, target_employee_id, requester_date, target_date)
      VALUES (${ctx.b.orgId}, ${ctx.b.report.employeeId}, ${ctx.b.peer.employeeId}, '2030-04-01', '2030-04-02')
      RETURNING id`;
    if (!a || !b) throw new Error("Missing swap fixtures");
    swapA = a.id;
    swapB = b.id;
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/shifts/assignments",
    path: () => `/v1/shifts/assignments?${dateQuery}`,
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const ids = (body as { employeeId: string }[]).map(
          (row) => row.employeeId,
        );
        expect(ids).not.toContain(c.b.report.employeeId);
        if (
          [
            c.a.admin.id,
            c.a.manager.id,
            c.a.report.id,
            c.a.auditor.id,
          ].includes(who.id)
        ) {
          expect(ids).toContain(c.a.report.employeeId);
        } else {
          expect(ids).not.toContain(c.a.report.employeeId);
        }
        if ([c.a.admin.id, c.a.peer.id, c.a.auditor.id].includes(who.id)) {
          expect(ids).toContain(c.a.peer.employeeId);
        } else {
          expect(ids).not.toContain(c.a.peer.employeeId);
        }
      },
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({
          path: `/v1/shifts/assignments?${dateQuery}&employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/shifts/swaps",
    path: () => "/v1/shifts/swaps",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const ids = (body as { id: string }[]).map((row) => row.id);
        expect(ids).not.toContain(swapB);
        if (
          who.id === c.a.manager.id ||
          who.id === c.a.admin.id ||
          who.id === c.a.report.id ||
          who.id === c.a.peer.id ||
          who.id === c.a.auditor.id
        ) {
          expect(ids).toContain(swapA);
        }
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/shifts/swaps?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/shifts/assignments",
    path: () => "/v1/shifts/assignments",
    validBody: (c) => assign(c.a.report.employeeId),
    invalidBody: () => ({ assignments: [{ employeeId: "bad", date: "bad" }] }),
    malformedJson: true,
    allow: ["admin", "manager"],
    deny: ["report", "peer", "auditor"],
    success: { status: 200 },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({ body: assign(c.b.report.employeeId) }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM shift_assignments WHERE organization_id = ${c.b.orgId}`;
          expect(row?.count).toBe(2);
        },
      },
    ],
  });

  it("accepts a shift template from the same tenant", async () => {
    const response = await ctx.app.request("/v1/shifts/assignments", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify(
        assign(ctx.a.report.employeeId, ctx.ra.shiftTemplateId),
      ),
    });
    expect(response.status).toBe(200);
    const [row] = await ctx.db.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM shift_assignments
      WHERE organization_id = ${ctx.a.orgId}
        AND employee_id = ${ctx.a.report.employeeId}
        AND shift_template_id = ${ctx.ra.shiftTemplateId}`;
    expect(row?.count).toBe(1);
  });

  it("rejects a shift template from another tenant without creating an assignment", async () => {
    const response = await ctx.app.request("/v1/shifts/assignments", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify(
        assign(ctx.a.report.employeeId, ctx.rb.shiftTemplateId),
      ),
    });
    expect(response.status).toBe(404);
    const [row] = await ctx.db.sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM shift_assignments
      WHERE organization_id = ${ctx.a.orgId}
        AND shift_template_id = ${ctx.rb.shiftTemplateId}`;
    expect(row?.count).toBe(0);
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/shifts/swaps/:id",
    path: () => `/v1/shifts/swaps/${swapA}`,
    validBody: () => ({ status: "rejected" }),
    invalidBody: () => ({ status: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: { status: 200 },
    crossTenant: [
      {
        label: "swap of tenant B",
        request: () => ({ path: `/v1/shifts/swaps/${swapB}` }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ status: string }[]>`
          SELECT status FROM shift_swaps WHERE id = ${swapB}`;
          expect(row?.status).toBe("pending");
        },
      },
    ],
  });
});
