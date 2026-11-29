import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// Leave configuration and lifecycle: LEA-001 leave types, LEA-005 cancel
// with a compensating ledger reversal, LEA-007 blackouts, LEA-008
// delegations, PRD section 8 "RLS tenant isolation verified by tests".
// Runs on the RLS-bound librehr_app pool. Tenant B gets an approved request
// with a usage entry, so a cross-tenant cancel would show up in its ledger.

describe("leave config and lifecycle authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  /** Pending requests of tenant A's report, one per cancel case. */
  const pending: string[] = [];
  let bApprovedId = "";
  /** A department of tenant A that the manager does not lead. */
  let aOtherDeptId = "";

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const { sql } = ctx.db;
    const { a, b, ra, rb } = ctx;
    for (let day = 10; day < 20; day++) {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO leave_requests (organization_id, employee_id, leave_type_id,
                                    start_date, end_date, working_days)
        VALUES (${a.orgId}, ${a.report.employeeId}, ${ra.leaveTypeId},
                ${`2030-09-${day}`}, ${`2030-09-${day}`}, 1)
        RETURNING id`;
      if (row) pending.push(row.id);
    }
    const [approved] = await sql<{ id: string }[]>`
      INSERT INTO leave_requests (organization_id, employee_id, leave_type_id,
                                  start_date, end_date, working_days, status)
      VALUES (${b.orgId}, ${b.report.employeeId}, ${rb.leaveTypeId},
              '2030-07-01', '2030-07-02', 2, 'approved')
      RETURNING id`;
    bApprovedId = approved?.id ?? "";
    await sql`
      INSERT INTO leave_ledger (organization_id, employee_id, leave_type_id,
                                entry_type, amount, source_ref, effective_date)
      VALUES (${b.orgId}, ${b.report.employeeId}, ${rb.leaveTypeId},
              'usage', -2, ${bApprovedId}, '2030-07-01')`;
    const [dept] = await sql<{ id: string }[]>`
      INSERT INTO departments (organization_id, name)
      VALUES (${a.orgId}, 'Fixture other dept') RETURNING id`;
    aOtherDeptId = dept?.id ?? "";
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const count = async (query: Promise<{ n: number }[]>) =>
    (await query)[0]?.n ?? -1;
  const rowsIn = (table: string, orgId: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ${ctx.db.sql(table)}
      WHERE organization_id = ${orgId}`);
  const nextPending = () => {
    const id = pending.shift();
    if (!id) throw new Error("seed more pending requests");
    return `/v1/leave/requests/${id}/cancel`;
  };
  /** Sends `{` and expects a 400, never a 500 from the JSON parser. */
  const rejectsMalformed = (path: string) =>
    it("rejects malformed JSON with 400", async () => {
      const res = await ctx.app.request(path, {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: "{",
      });
      expect(res.status).toBe(400);
    });

  describe("leave types (LEA-001)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/leave/types",
      path: () => "/v1/leave/types",
      // Pinned: every member lists the leave types to request leave.
      allow: PERSONAS,
      deny: [],
      success: {
        status: 200,
        assert: (body, c) =>
          expect((body as { id: string }[]).map((t) => t.id)).toContain(
            c.ra.leaveTypeId,
          ),
      },
      crossTenant: [
        {
          label: "list omits tenant B's types",
          request: () => ({}),
          expect: 200,
        },
      ],
    });

    let code = 0;
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/leave/types",
      path: () => "/v1/leave/types",
      validBody: () => ({ name: "Matrix leave", code: `matrix-${code++}` }),
      invalidBody: () => ({ name: "", code: "" }),
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) => expect(body).toMatchObject({ name: "Matrix leave" }),
      },
      crossTenant: [
        {
          label: "creates in tenant A only",
          request: () => ({}),
          expect: 201,
          verify: async (c) => {
            expect(await rowsIn("leave_types", c.b.orgId)).toBe(1);
          },
        },
      ],
    });
    rejectsMalformed("/v1/leave/types");
  });

  describe("cancel (LEA-005)", () => {
    // Cancelling another person's request needs org-wide approve scope, so
    // the report's own manager is refused too (reports scope).
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/leave/requests/:id/cancel",
      path: nextPending,
      allow: ["admin", "report"],
      deny: ["manager", "peer", "auditor"],
      success: {
        status: 200,
        assert: (body, c) =>
          expect(body).toMatchObject({
            status: "cancelled",
            employeeId: c.a.report.employeeId,
          }),
      },
      crossTenant: [
        {
          state: "pending",
          id: (c: TwoTenantContext) => c.rb.leaveRequestId,
        },
        { state: "approved", id: () => bApprovedId },
      ].flatMap(({ state, id }) =>
        (["admin", "report"] as const).map((who) => ({
          label: `${state} request of tenant B as ${who}`,
          as: who,
          request: (c: TwoTenantContext) => ({
            path: `/v1/leave/requests/${id(c)}/cancel`,
          }),
          verify: async (c: TwoTenantContext) => {
            const [row] = await c.db.sql<{ status: string }[]>`
              SELECT status FROM leave_requests WHERE id = ${id(c)}`;
            expect(row?.status).toBe(state);
            // Only the seeded usage entry: no reversal was appended.
            expect(await rowsIn("leave_ledger", c.b.orgId)).toBe(1);
            const audits = await count(c.db.sql<{ n: number }[]>`
              SELECT count(*)::int AS n FROM audit_log
              WHERE resource_id = ${id(c)}`);
            expect(audits).toBe(0);
          },
        })),
      ),
    });

    it("returns 404, not 500, for a malformed id", async () => {
      const res = await ctx.app.request(
        "/v1/leave/requests/not-a-uuid/cancel",
        {
          method: "POST",
          headers: as(ctx.a.admin),
        },
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: "REQUEST_NOT_FOUND" });
    });
  });

  describe("blackouts (LEA-007)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/leave/blackouts",
      path: () => "/v1/leave/blackouts",
      // Pinned: every member sees blackouts before requesting leave.
      allow: PERSONAS,
      deny: [],
      success: {
        status: 200,
        assert: (body, c) =>
          expect((body as { id: string }[]).map((b) => b.id)).toContain(
            c.ra.blackoutId,
          ),
      },
      crossTenant: [
        {
          label: "list omits tenant B's blackouts",
          request: () => ({}),
          expect: 200,
        },
        {
          label: "filter by tenant B's department",
          request: (c) => ({
            path: `/v1/leave/blackouts?departmentId=${c.rb.departmentId}`,
          }),
          expect: 200,
        },
      ],
    });

    const blackout = (departmentId?: string) => ({
      ...(departmentId ? { departmentId } : {}),
      startDate: "2030-11-02",
      endDate: "2030-11-03",
      reason: "Matrix closing",
    });
    /** B keeps its one blackout, and nothing in A points at B's department. */
    const bBlackoutsUntouched = async (c: TwoTenantContext) => {
      expect(await rowsIn("blackout_periods", c.b.orgId)).toBe(1);
      const refs = await count(c.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM blackout_periods
        WHERE department_id = ${c.rb.departmentId}`);
      expect(refs).toBe(1);
    };

    // The manager leads tenant A's fixture department, so may manage its
    // blackouts; employees and the auditor never may.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/leave/blackouts",
      path: () => "/v1/leave/blackouts",
      validBody: (c) => blackout(c.ra.departmentId),
      invalidBody: () => ({ startDate: "2030-11-03", endDate: "2030-11-02" }),
      malformedJson: true,
      allow: ["admin", "manager"],
      deny: ["report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body, c) =>
          expect(body).toMatchObject({ departmentId: c.ra.departmentId }),
      },
      crossTenant: (["admin", "manager"] as const).map((who) => ({
        label: `departmentId of tenant B as ${who}`,
        as: who,
        request: (c: TwoTenantContext) => ({
          body: blackout(c.rb.departmentId),
        }),
        verify: bBlackoutsUntouched,
      })),
    });

    it("lets only org.write create an org-wide blackout", async () => {
      const post = (who: "admin" | "manager") =>
        ctx.app.request("/v1/leave/blackouts", {
          method: "POST",
          headers: as(ctx.a[who], true),
          body: JSON.stringify(blackout()),
        });
      expect((await post("manager")).status).toBe(403);
      const res = await post("admin");
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ departmentId: null });
    });

    it("refuses a manager a department they do not lead", async () => {
      const res = await ctx.app.request("/v1/leave/blackouts", {
        method: "POST",
        headers: as(ctx.a.manager, true),
        body: JSON.stringify(blackout(aOtherDeptId)),
      });
      expect(res.status).toBe(403);
      const rows = await count(ctx.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM blackout_periods
        WHERE department_id = ${aOtherDeptId}`);
      expect(rows).toBe(0);
    });
  });

  describe("delegations (LEA-008)", () => {
    // Only roles that approve for others can hand that power over.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/leave/delegations",
      path: () => "/v1/leave/delegations",
      validBody: (c) => ({
        delegateEmployeeId: c.a.peer.employeeId,
        startDate: "2030-08-01",
        endDate: "2030-08-15",
      }),
      invalidBody: (c) => ({
        delegateEmployeeId: c.a.peer.employeeId,
        startDate: "2030-08-15",
        endDate: "2030-08-01",
      }),
      allow: ["admin", "manager"],
      deny: ["report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body, c, who) =>
          expect(body).toMatchObject({
            managerEmployeeId: who.employeeId,
            delegateEmployeeId: c.a.peer.employeeId,
          }),
      },
      crossTenant: (["admin", "manager"] as const).map((who) => ({
        label: `delegate of tenant B as ${who}`,
        as: who,
        request: (c: TwoTenantContext) => ({
          body: {
            delegateEmployeeId: c.b.report.employeeId,
            startDate: "2030-08-01",
            endDate: "2030-08-15",
          },
        }),
        verify: async (c: TwoTenantContext) => {
          expect(await rowsIn("approval_delegations", c.b.orgId)).toBe(0);
          const refs = await count(c.db.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM approval_delegations
            WHERE delegate_employee_id = ${c.b.report.employeeId}`);
          expect(refs).toBe(0);
        },
      })),
    });
    rejectsMalformed("/v1/leave/delegations");

    it("lists tenant A's delegations without tenant B's people", async () => {
      const res = await ctx.app.request("/v1/leave/delegations", {
        headers: as(ctx.a.admin),
      });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      expect(JSON.parse(text)).not.toHaveLength(0);
      expectNoLeak(text, tenantMarkers(ctx.b, ctx.rb));
    });
  });
});
