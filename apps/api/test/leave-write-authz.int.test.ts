import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// LEA-002, LEA-004, LEA-007 and LEA-010. Each request is made through
// the RLS-bound app; superuser reads only verify that tenant B was untouched.
describe("leave write authorization matrix", () => {
  let ctx: TwoTenantContext;
  let policyA = "";
  let policyB = "";
  const pending: string[] = [];
  const blackouts: string[] = [];
  const get = () => ctx;
  const next = (ids: string[]) => {
    const id = ids.shift();
    if (!id) throw new Error("matrix fixture exhausted");
    return id;
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const { sql } = ctx.db;
    for (const [org, type] of [
      [ctx.a, ctx.ra.leaveTypeId],
      [ctx.b, ctx.rb.leaveTypeId],
    ] as const) {
      const [row] = await sql<
        { id: string }[]
      >`INSERT INTO leave_policies (organization_id, leave_type_id, name) VALUES (${org.orgId}, ${type}, 'Matrix policy') RETURNING id`;
      if (org === ctx.a) policyA = row?.id ?? "";
      else policyB = row?.id ?? "";
    }
    for (let i = 0; i < 10; i++) {
      const [req] = await sql<
        { id: string }[]
      >`INSERT INTO leave_requests (organization_id, employee_id, leave_type_id, start_date, end_date, working_days) VALUES (${ctx.a.orgId}, ${ctx.a.report.employeeId}, ${ctx.ra.leaveTypeId}, '2032-03-01', '2032-03-01', 1) RETURNING id`;
      const [blackout] = await sql<
        { id: string }[]
      >`INSERT INTO blackout_periods (organization_id, department_id, start_date, end_date, reason) VALUES (${ctx.a.orgId}, ${ctx.ra.departmentId}, '2032-04-01', '2032-04-02', 'Matrix') RETURNING id`;
      if (req) pending.push(req.id);
      if (blackout) blackouts.push(blackout.id);
    }
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const leaveBody = (c: TwoTenantContext) => ({
    leaveTypeId: c.ra.leaveTypeId,
    startDate: "2031-02-03",
    endDate: "2031-02-03",
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/leave/requests",
    path: () => "/v1/leave/requests",
    validBody: leaveBody,
    invalidBody: () => ({}),
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 201,
      assert: (body, _c, who) =>
        expect(body).toMatchObject({ employeeId: who.employeeId }),
    },
    crossTenant: [
      {
        label: "foreign employee",
        request: (c) => ({
          body: { ...leaveBody(c), employeeId: c.b.report.employeeId },
        }),
      },
      {
        label: "foreign leave type",
        request: (c) => ({
          body: { ...leaveBody(c), leaveTypeId: c.rb.leaveTypeId },
        }),
        verify: async (c) => {
          const [row] = await c.db.sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM leave_requests WHERE organization_id = ${c.b.orgId}`;
          expect(row?.n).toBe(1);
        },
      },
    ],
  });
  it("lets an admin submit on behalf of a colleague", async () => {
    const res = await ctx.app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        ...leaveBody(ctx),
        employeeId: ctx.a.report.employeeId,
        startDate: "2031-02-04",
        endDate: "2031-02-04",
      }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      employeeId: ctx.a.report.employeeId,
    });
  });
  it("does not persist a refused auditor request", async () => {
    const [row] = await ctx.db.sql<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM leave_requests WHERE employee_id = ${ctx.a.auditor.employeeId}`;
    expect(row?.n).toBe(0);
  });
  it("does not distinguish a foreign employee from a nonexistent one", async () => {
    const request = (employeeId: string) =>
      ctx.app.request("/v1/leave/requests", {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify({ ...leaveBody(ctx), employeeId }),
      });
    const foreign = await request(ctx.b.report.employeeId);
    const missing = await request("00000000-0000-4000-8000-000000000000");
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });
  it("refuses a manager submitting on behalf of their report", async () => {
    const res = await ctx.app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(ctx.a.manager, true),
      body: JSON.stringify({
        ...leaveBody(ctx),
        employeeId: ctx.a.report.employeeId,
      }),
    });
    expect(res.status).toBe(403);
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/leave/requests/:id/decide",
    path: () => `/v1/leave/requests/${next(pending)}/decide`,
    validBody: () => ({ decision: "reject", reason: "Matrix decision" }),
    invalidBody: () => ({ decision: "unknown" }),
    allow: ["admin", "manager"],
    deny: ["report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => expect(body).toMatchObject({ status: "rejected" }),
    },
    crossTenant: [
      {
        label: "foreign request",
        request: (c) => ({
          path: `/v1/leave/requests/${c.rb.leaveRequestId}/decide`,
        }),
        verify: async (c) => {
          const [r] = await c.db.sql<
            { status: string }[]
          >`SELECT status FROM leave_requests WHERE id = ${c.rb.leaveRequestId}`;
          expect(r?.status).toBe("pending");
        },
      },
    ],
  });
  it("refuses a manager deciding an unrelated employee's request", async () => {
    const [row] = await ctx.db.sql<
      { id: string }[]
    >`INSERT INTO leave_requests (organization_id, employee_id, leave_type_id, start_date, end_date, working_days) VALUES (${ctx.a.orgId}, ${ctx.a.peer.employeeId}, ${ctx.ra.leaveTypeId}, '2032-03-01', '2032-03-01', 1) RETURNING id`;
    const res = await ctx.app.request(`/v1/leave/requests/${row?.id}/decide`, {
      method: "POST",
      headers: as(ctx.a.manager, true),
      body: JSON.stringify({ decision: "reject" }),
    });
    expect(res.status).toBe(403);
  });

  const adjustment = (c: TwoTenantContext) => ({
    employeeId: c.a.report.employeeId,
    leaveTypeId: c.ra.leaveTypeId,
    amount: 1,
    note: "Matrix adjustment",
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/leave/adjust",
    path: () => "/v1/leave/adjust",
    validBody: adjustment,
    invalidBody: () => ({}),
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign employee",
        request: (c) => ({
          body: { ...adjustment(c), employeeId: c.b.report.employeeId },
        }),
      },
      {
        label: "foreign leave type",
        request: (c) => ({
          body: { ...adjustment(c), leaveTypeId: c.rb.leaveTypeId },
        }),
        verify: async (c) => {
          const [r] = await c.db.sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM leave_ledger WHERE organization_id = ${c.b.orgId}`;
          expect(r?.n).toBe(0);
        },
      },
    ],
  });
  const policyBody = (c: TwoTenantContext) => ({
    leaveTypeId: c.ra.leaveTypeId,
    name: "Matrix new policy",
    annualAllowanceDays: 3,
    accrualMethod: "monthly",
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/leave/policies",
    path: () => "/v1/leave/policies",
    validBody: policyBody,
    invalidBody: () => ({}),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: { status: 201 },
    crossTenant: [
      {
        label: "foreign leave type",
        request: (c) => ({
          body: { ...policyBody(c), leaveTypeId: c.rb.leaveTypeId },
        }),
      },
    ],
  });
  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/leave/policies/:id",
    path: () => `/v1/leave/policies/${policyA}`,
    validBody: () => ({ fullTimeHoursPerWeek: 37.5 }),
    invalidBody: () => ({}),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ fullTimeHoursPerWeek: 37.5 }),
    },
    crossTenant: [
      {
        label: "foreign policy",
        request: () => ({ path: `/v1/leave/policies/${policyB}` }),
        verify: async (c) => {
          const [r] = await c.db.sql<
            { hours: string | null }[]
          >`SELECT full_time_hours_per_week::text AS hours FROM leave_policies WHERE id = ${policyB}`;
          expect(r?.hours).toBeNull();
        },
      },
    ],
  });
  describeEndpoint(get, {
    method: "DELETE",
    route: "/v1/leave/blackouts/:id",
    path: () => `/v1/leave/blackouts/${next(blackouts)}`,
    allow: ["admin", "manager"],
    deny: ["report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => expect(body).toMatchObject({ success: true }),
    },
    crossTenant: [
      {
        label: "foreign blackout",
        request: (c) => ({ path: `/v1/leave/blackouts/${c.rb.blackoutId}` }),
        verify: async (c) => {
          const [r] = await c.db.sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM blackout_periods WHERE id = ${c.rb.blackoutId}`;
          expect(r?.n).toBe(1);
        },
      },
    ],
  });
  it("refuses a manager deleting an organization-wide blackout", async () => {
    const [row] = await ctx.db.sql<
      { id: string }[]
    >`INSERT INTO blackout_periods (organization_id, start_date, end_date, reason) VALUES (${ctx.a.orgId}, '2032-05-01', '2032-05-02', 'Matrix') RETURNING id`;
    const res = await ctx.app.request(`/v1/leave/blackouts/${row?.id}`, {
      method: "DELETE",
      headers: as(ctx.a.manager),
    });
    expect(res.status).toBe(403);
  });
});
