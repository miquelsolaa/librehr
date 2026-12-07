import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// LEA-001/004/005: policy and employee leave reads respect the caller's
// role, employee scope, and tenant.
describe("leave read authorization", () => {
  let ctx: TwoTenantContext;
  let policyA: string;
  let policyB: string;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const [a] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO leave_policies (organization_id, leave_type_id, name)
      VALUES (${ctx.a.orgId}, ${ctx.ra.leaveTypeId}, 'Policy A') RETURNING id`;
    const [b] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO leave_policies (organization_id, leave_type_id, name)
      VALUES (${ctx.b.orgId}, ${ctx.rb.leaveTypeId}, 'Policy B') RETURNING id`;
    if (!a || !b) throw new Error("Missing leave policy fixtures");
    policyA = a.id;
    policyB = b.id;
    await ctx.db.sql`
      INSERT INTO leave_ledger (organization_id, employee_id, entry_type, amount, effective_date)
      VALUES (${ctx.a.orgId}, ${ctx.a.report.employeeId}, 'adjustment', 3, '2030-01-01'),
             (${ctx.b.orgId}, ${ctx.b.report.employeeId}, 'adjustment', 7, '2030-01-01')`;
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/leave/policies",
    path: () => "/v1/leave/policies",
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => {
        expect(JSON.stringify(body)).toContain(policyA);
        expect(JSON.stringify(body)).not.toContain(policyB);
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/leave/policies?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/leave/balance",
    path: (c) => `/v1/leave/balance?employeeId=${c.a.report.employeeId}`,
    allow: ["admin", "manager", "report"],
    deny: ["peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => expect(body).toMatchObject({ currentBalance: 3 }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({
          path: `/v1/leave/balance?employeeId=${c.b.report.employeeId}`,
        }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/leave/requests",
    path: () => "/v1/leave/requests",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const text = JSON.stringify(body);
        expect(text).not.toContain(c.rb.leaveRequestId);
        if ([c.a.admin.id, c.a.manager.id, c.a.report.id].includes(who.id)) {
          expect(text).toContain(c.ra.leaveRequestId);
        } else {
          expect(text).not.toContain(c.ra.leaveRequestId);
        }
      },
    },
    crossTenant: [
      {
        label: "another tenant's employee filter",
        request: (c) => ({
          path: `/v1/leave/requests?employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  it("keeps employee filters inside the caller's leave scope", async () => {
    const foreign = await ctx.app.request(
      `/v1/leave/requests?employeeId=${ctx.b.report.employeeId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(foreign.status).toBe(200);
    expect(await foreign.json()).toEqual([]);

    const peer = await ctx.app.request(
      `/v1/leave/requests?employeeId=${ctx.a.report.employeeId}`,
      { headers: as(ctx.a.peer) },
    );
    expect(peer.status).toBe(200);
    expect(JSON.stringify(await peer.json())).not.toContain(
      ctx.ra.leaveRequestId,
    );
  });

  it("does not return tenant B's leave policy when B is named in a query", async () => {
    const response = await ctx.app.request(
      `/v1/leave/policies?organizationId=${ctx.b.orgId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain(policyA);
    expect(text).not.toContain(policyB);
  });
});
