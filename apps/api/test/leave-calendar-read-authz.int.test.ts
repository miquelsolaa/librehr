import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const CALENDAR_READERS = PERSONAS.filter((p) => p !== "auditor");

// LEA-004/008/009: approvals, delegations and calendars are tenant scoped.
describe("leave calendar and approval read authorization", () => {
  let ctx: TwoTenantContext;
  let delegationA: string;
  let delegationB: string;
  let absenceA: string;
  let absenceB: string;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const [a] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO approval_delegations
        (organization_id, manager_employee_id, delegate_employee_id, start_date, end_date)
      VALUES (${ctx.a.orgId}, ${ctx.a.manager.employeeId}, ${ctx.a.peer.employeeId},
        '2000-01-01', '2000-01-02') RETURNING id`;
    const [b] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO approval_delegations
        (organization_id, manager_employee_id, delegate_employee_id, start_date, end_date)
      VALUES (${ctx.b.orgId}, ${ctx.b.manager.employeeId}, ${ctx.b.peer.employeeId},
        '2000-01-01', '2000-01-02') RETURNING id`;
    if (!a || !b) throw new Error("Missing delegation fixtures");
    delegationA = a.id;
    delegationB = b.id;

    const insertAbsence = (orgId: string, employeeId: string, typeId: string) =>
      ctx.db.sql<{ id: string }[]>`
        INSERT INTO leave_requests
          (organization_id, employee_id, leave_type_id, start_date, end_date, working_days, status)
        VALUES (${orgId}, ${employeeId}, ${typeId},
          (now() AT TIME ZONE 'Europe/Madrid')::date,
          (now() AT TIME ZONE 'Europe/Madrid')::date, 1, 'approved')
        RETURNING id`;
    const [approvedA] = await insertAbsence(
      ctx.a.orgId,
      ctx.a.report.employeeId,
      ctx.ra.leaveTypeId,
    );
    const [approvedB] = await insertAbsence(
      ctx.b.orgId,
      ctx.b.report.employeeId,
      ctx.rb.leaveTypeId,
    );
    if (!approvedA || !approvedB) throw new Error("Missing absence fixtures");
    absenceA = approvedA.id;
    absenceB = approvedB.id;
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/leave/delegations",
    path: () => "/v1/leave/delegations",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const ids = (body as { id: string }[]).map((item) => item.id);
        expect(ids).not.toContain(delegationB);
        if ([c.a.admin.id, c.a.manager.id, c.a.peer.id].includes(who.id)) {
          expect(ids).toContain(delegationA);
        } else {
          expect(ids).not.toContain(delegationA);
        }
      },
    },
    crossTenant: [
      {
        label: "employee of another tenant",
        request: (c) => ({
          path: `/v1/leave/delegations?employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/approvals/pending",
    path: () => "/v1/approvals/pending",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const text = JSON.stringify(body);
        expect(text).not.toContain(c.rb.leaveRequestId);
        if ([c.a.admin.id, c.a.manager.id].includes(who.id)) {
          expect(text).toContain(c.ra.leaveRequestId);
        } else {
          expect(text).not.toContain(c.ra.leaveRequestId);
        }
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/approvals/pending?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/calendar/team-absences",
    // The default window (today and the next 30 days) holds the fixtures.
    path: () => "/v1/calendar/team-absences",
    // The external auditor holds no leave.request.read at any scope.
    allow: CALENDAR_READERS,
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const rows = body as { requestId: string; leaveTypeCode: string }[];
        const row = rows.find((item) => item.requestId === absenceA);
        expect(rows.some((item) => item.requestId === absenceB)).toBe(false);
        expect(row).toBeDefined();
        if ([c.a.admin.id, c.a.manager.id, c.a.report.id].includes(who.id)) {
          expect(row?.leaveTypeCode).not.toBe("away");
        } else {
          expect(row?.leaveTypeCode).toBe("away");
        }
      },
    },
    crossTenant: [
      {
        label: "department of another tenant",
        request: (c) => ({
          path: `/v1/calendar/team-absences?departmentId=${c.rb.departmentId}`,
        }),
        expect: 200,
      },
    ],
  });

  it("does not return absences when filtering by another tenant's department", async () => {
    const response = await ctx.app.request(
      `/v1/calendar/team-absences?departmentId=${ctx.rb.departmentId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  describe("GET /v1/calendar/team-absences date range", () => {
    const status = async (query: string) =>
      (
        await ctx.app.request(`/v1/calendar/team-absences?${query}`, {
          headers: as(ctx.a.admin),
        })
      ).status;

    it("accepts a range of 366 days", async () => {
      expect(await status("startDate=2028-01-01&endDate=2029-01-01")).toBe(200);
    });
    it("rejects a longer range with 400", async () => {
      expect(await status("startDate=2028-01-01&endDate=2029-01-02")).toBe(400);
      expect(await status("startDate=2000-01-01&endDate=2099-12-31")).toBe(400);
    });
    it("rejects an end date far from the default start with 400", async () => {
      expect(await status("endDate=2099-12-31")).toBe(400);
    });
    it("rejects an end date before the start date with 400", async () => {
      expect(await status("startDate=2028-03-10&endDate=2028-03-01")).toBe(400);
    });
    it("rejects an impossible date with 400", async () => {
      expect(await status("startDate=2028-13-40&endDate=2028-03-01")).toBe(400);
    });
  });

  describe("GET /v1/calendar/feed.ics", () => {
    it("requires authentication", async () => {
      expect((await ctx.app.request("/v1/calendar/feed.ics")).status).toBe(401);
    });

    it("forbids the auditor, who holds no leave.request.read", async () => {
      const response = await ctx.app.request("/v1/calendar/feed.ics", {
        headers: as(ctx.a.auditor),
      });
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      expect(await response.text()).not.toContain(absenceA);
    });

    it.each(CALENDAR_READERS)(
      "returns only the caller's tenant and masks leave type for %s",
      async (who) => {
        const response = await ctx.app.request("/v1/calendar/feed.ics", {
          headers: as(ctx.a[who]),
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/calendar");
        const text = await response.text();
        expect(text).toContain(absenceA);
        expect(text).not.toContain(absenceB);
        if (who === "peer") {
          expect(text).toContain("Away");
          expect(text).not.toContain("Fixture leave");
        }
      },
    );
  });
});
