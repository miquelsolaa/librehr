import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ORG-007 / AUTH-005: restricted runtime role, five personas, and two tenants.
describe("membership and invitation write authorization", () => {
  let ctx: TwoTenantContext;
  let patchId: string;
  let endId: string;
  let peerId: string;
  let foreignId: string;
  const get = () => ctx;
  const denied = ["manager", "report", "peer", "auditor"] as const;
  const employeePath = (c: TwoTenantContext) =>
    `/v1/employees/${c.a.report.employeeId}/memberships`;
  const membershipRows = async () =>
    ctx.db
      .sql`SELECT id, organization_id, employee_id, role, end_date, ended_by FROM employee_memberships ORDER BY id`;
  const auditCount = async () =>
    (
      await ctx.db.sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM audit_log`
    )[0]!.n;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const seed = async (
      org: string,
      employee: string,
      dept: string,
      actor: string,
      start: string,
    ) => {
      const [row] = await ctx.db.sql<
        { id: string }[]
      >`INSERT INTO employee_memberships
        (organization_id, employee_id, department_id, created_by, start_date, end_date, role)
        VALUES (${org}, ${employee}, ${dept}, ${actor}, ${start}, ${start}, 'fixture') RETURNING id`;
      if (!row) throw new Error("fixture insert failed");
      return row.id;
    };
    patchId = await seed(
      ctx.a.orgId,
      ctx.a.report.employeeId,
      ctx.ra.departmentId,
      ctx.a.admin.id,
      "2030-01-01",
    );
    endId = await seed(
      ctx.a.orgId,
      ctx.a.report.employeeId,
      ctx.ra.departmentId,
      ctx.a.admin.id,
      "2030-02-01",
    );
    peerId = await seed(
      ctx.a.orgId,
      ctx.a.peer.employeeId,
      ctx.ra.departmentId,
      ctx.a.admin.id,
      "2030-03-01",
    );
    foreignId = await seed(
      ctx.b.orgId,
      ctx.b.report.employeeId,
      ctx.rb.departmentId,
      ctx.b.admin.id,
      "2030-01-01",
    );
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/:id/memberships",
    path: employeePath,
    validBody: (c) => ({
      departmentId: c.ra.departmentId,
      startDate: "2031-01-01",
    }),
    invalidBody: () => ({}),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign employee",
        request: (c) => ({
          path: `/v1/employees/${c.b.report.employeeId}/memberships`,
        }),
      },
      {
        label: "foreign department",
        request: (c) => ({
          body: { departmentId: c.rb.departmentId, startDate: "2031-02-01" },
        }),
      },
    ],
  });
  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/employees/:id/memberships/:membershipId",
    path: (c) => `${employeePath(c)}/${patchId}`,
    validBody: () => ({ role: "updated" }),
    invalidBody: () => ({ allocationPercent: 101 }),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign membership on local employee",
        request: (c) => ({ path: `${employeePath(c)}/${foreignId}` }),
      },
      {
        label: "foreign employee and membership",
        request: (c) => ({
          path: `/v1/employees/${c.b.report.employeeId}/memberships/${foreignId}`,
        }),
      },
    ],
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/:id/memberships/:membershipId/end",
    path: (c) => `${employeePath(c)}/${endId}/end`,
    validBody: () => ({ endDate: "2030-02-01", reason: "other" }),
    invalidBody: () => ({ endDate: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign membership on local employee",
        request: (c) => ({ path: `${employeePath(c)}/${foreignId}/end` }),
      },
      {
        label: "foreign employee and membership",
        request: (c) => ({
          path: `/v1/employees/${c.b.report.employeeId}/memberships/${foreignId}/end`,
        }),
      },
    ],
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/invitations",
    path: () => "/v1/invitations",
    validBody: (c) => ({
      email: "matrix-invite@example.invalid",
      role: "employee",
      departmentId: c.ra.departmentId,
    }),
    invalidBody: () => ({ email: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign department",
        request: (c) => ({
          body: {
            email: "foreign-invite@example.invalid",
            role: "employee",
            departmentId: c.rb.departmentId,
          },
        }),
        verify: async (c) => {
          const rows = await c.db
            .sql`SELECT id FROM invitations WHERE email = 'foreign-invite@example.invalid'`;
          expect(rows).toHaveLength(0);
        },
      },
    ],
  });

  it("rejects denied and mismatched membership writes without data or audit changes", async () => {
    const rows = await membershipRows();
    const audit = await auditCount();
    const calls: {
      path: string;
      method: string;
      body: object;
      who: typeof ctx.a.admin;
      status: number;
    }[] = [];
    for (const role of denied) {
      calls.push({
        path: employeePath(ctx),
        method: "POST",
        body: { departmentId: ctx.ra.departmentId, startDate: "2032-01-01" },
        who: ctx.a[role],
        status: 403,
      });
      calls.push({
        path: `${employeePath(ctx)}/${patchId}`,
        method: "PATCH",
        body: { role: "rejected" },
        who: ctx.a[role],
        status: 403,
      });
      calls.push({
        path: `${employeePath(ctx)}/${endId}/end`,
        method: "POST",
        body: { endDate: "2030-02-01", reason: "other" },
        who: ctx.a[role],
        status: 403,
      });
    }
    for (const [id, method, body] of [
      [peerId, "PATCH", { role: "rejected" }],
      [peerId, "POST", { endDate: "2030-03-01", reason: "other" }],
      [foreignId, "PATCH", { role: "rejected" }],
      [foreignId, "POST", { endDate: "2030-01-01", reason: "other" }],
    ] as const) {
      calls.push({
        path: `${employeePath(ctx)}/${id}${method === "POST" ? "/end" : ""}`,
        method,
        body,
        who: ctx.a.admin,
        status: 404,
      });
    }
    for (const c of calls) {
      const res = await ctx.app.request(c.path, {
        method: c.method,
        headers: as(c.who, true),
        body: JSON.stringify(c.body),
      });
      expect(res.status).toBe(c.status);
    }
    expect(await membershipRows()).toEqual(rows);
    expect(await auditCount()).toBe(audit);
  });

  it("rejects unauthorized invitations without inserting or auditing", async () => {
    const before = await auditCount();
    for (const role of denied) {
      const res = await ctx.app.request("/v1/invitations", {
        method: "POST",
        headers: as(ctx.a[role], true),
        body: JSON.stringify({
          email: `${role}@denied.example.invalid`,
          role: "employee",
          departmentId: ctx.ra.departmentId,
        }),
      });
      expect(res.status).toBe(403);
    }
    const rows = await ctx.db
      .sql`SELECT id FROM invitations WHERE email LIKE '%@denied.example.invalid'`;
    expect(rows).toHaveLength(0);
    expect(await auditCount()).toBe(before);
  });
});
