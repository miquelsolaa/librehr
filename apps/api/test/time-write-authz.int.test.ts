import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeEventHashV2 } from "@librehr/core";
import { TimeRepository, withTenant } from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-003/004: corrections and period closures respect tenant and role scope.
describe("time correction and closure authorization", () => {
  let ctx: TwoTenantContext;
  let foreignEvent: string;
  let firstCorrection: string;
  let secondCorrection: string;
  let peerCorrection: string;
  let foreignCorrection: string;
  const get = () => ctx;
  const body = {
    proposedEventType: "clock_out",
    proposedOccurredAt: "2030-01-02T17:00:00Z",
    reason: "Fixture correction",
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const time = new TimeRepository();
    const row = await withTenant(
      ctx.db.sql,
      { organizationId: ctx.b.orgId },
      (tx) =>
        time.appendEvent(
          tx,
          (link) =>
            computeEventHashV2("fixture-chain-key-with-32-characters", link),
          {
            organizationId: ctx.b.orgId,
            employeeId: ctx.b.report.employeeId,
            eventType: "clock_in",
            occurredAt: new Date("2030-01-02T08:00:00Z"),
            source: "web",
            actorId: ctx.b.report.id,
          },
        ),
    );
    foreignEvent = row.id;
    const correction = async (orgId: string, employeeId: string) => {
      const [item] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO time_corrections
          (organization_id, employee_id, proposed_event_type, proposed_occurred_at, reason)
        VALUES (${orgId}, ${employeeId}, 'clock_out', '2030-01-03T17:00:00Z', 'Fixture correction')
        RETURNING id`;
      if (!item) throw new Error("Missing correction fixture");
      return item.id;
    };
    firstCorrection = await correction(ctx.a.orgId, ctx.a.report.employeeId);
    secondCorrection = await correction(ctx.a.orgId, ctx.a.report.employeeId);
    peerCorrection = await correction(ctx.a.orgId, ctx.a.peer.employeeId);
    foreignCorrection = await correction(ctx.b.orgId, ctx.b.report.employeeId);
    for (const [org, employee, actor] of [
      [ctx.a.orgId, ctx.a.report.employeeId, ctx.a.admin.id],
      [ctx.a.orgId, ctx.a.peer.employeeId, ctx.a.admin.id],
      [ctx.b.orgId, ctx.b.report.employeeId, ctx.b.admin.id],
    ] as const) {
      await ctx.db.sql`
        INSERT INTO timesheet_closures
          (organization_id, employee_id, period_start, period_end, action,
           totals, time_zone, actor_id)
        VALUES (${org}, ${employee}, '2020-01-01', '2020-01-31', 'close',
          ${ctx.db.sql.json({
            totalWorkedMinutes: 0,
            totalBreakMinutes: 0,
            totalExpectedHours: 0,
            totalOvertimeMinutes: 0,
          })}, 'Europe/Madrid', ${actor})`;
    }
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/time/corrections",
    path: () => "/v1/time/corrections",
    validBody: () => body,
    invalidBody: () => ({ proposedEventType: "clock_out" }),
    malformedJson: true,
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 201,
      assert: (result, _c, who) => {
        expect(result).toMatchObject({
          employeeId: who.employeeId,
          status: "pending",
        });
      },
    },
    crossTenant: [
      {
        label: "referenced event of another tenant",
        request: () => ({ body: { ...body, refEventId: foreignEvent } }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM time_corrections
          WHERE ref_event_id = ${foreignEvent}`;
          expect(row?.count).toBe(0);
        },
      },
    ],
  });

  describe("POST /v1/time/corrections/:id/decide", () => {
    const reject = { decision: "reject", reason: "Fixture decision" };
    const decide = (
      id: string,
      who?: "admin" | "manager" | "report" | "peer" | "auditor",
      payload: unknown = reject,
    ) =>
      ctx.app.request(`/v1/time/corrections/${id}/decide`, {
        method: "POST",
        headers: who
          ? as(ctx.a[who], true)
          : { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

    it("requires authentication and validates the payload", async () => {
      expect((await decide(firstCorrection)).status).toBe(401);
      expect(
        (await decide(firstCorrection, "admin", { decision: "invalid" }))
          .status,
      ).toBe(400);
    });
    it.each(["report", "peer", "auditor"] as const)(
      "refuses %s outside decision scope",
      async (who) => {
        const response = await decide(firstCorrection, who);
        expect(response.status).toBe(403);
        expect(await response.text()).not.toContain(ctx.b.orgId);
      },
    );
    it("refuses a manager deciding an unrelated employee's correction", async () => {
      expect((await decide(peerCorrection, "manager")).status).toBe(403);
    });
    it("lets administrators and managers decide in-scope requests", async () => {
      expect((await decide(firstCorrection, "admin")).status).toBe(200);
      expect((await decide(secondCorrection, "manager")).status).toBe(200);
      const rows = await ctx.db.sql<{ status: string }[]>`
        SELECT status FROM time_corrections WHERE id IN ${ctx.db.sql([firstCorrection, secondCorrection])}`;
      expect(rows.map((row) => row.status)).toEqual(["rejected", "rejected"]);
    });
    it("does not modify another tenant's request", async () => {
      const response = await decide(foreignCorrection, "admin");
      expect(response.status).toBe(404);
      const [row] = await ctx.db.sql<{ status: string }[]>`
        SELECT status FROM time_corrections WHERE id = ${foreignCorrection}`;
      expect(row?.status).toBe("pending");
    });
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/closures",
    path: () => "/v1/time/closures?month=2020-01",
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (result, c) => {
        const text = JSON.stringify(result);
        expect(text).toContain(c.a.report.employeeId);
        expect(text).toContain(c.a.peer.employeeId);
        expect(text).not.toContain(c.b.report.employeeId);
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/time/closures?month=2020-01&organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/time/closures",
    path: () => "/v1/time/closures",
    validBody: (c) => ({
      month: "2020-01",
      employeeIds: [c.a.report.employeeId],
    }),
    invalidBody: () => ({ month: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (result, c) =>
        expect(result).toMatchObject({
          results: [
            { employeeId: c.a.report.employeeId, status: "already_closed" },
          ],
        }),
    },
    crossTenant: [
      {
        label: "employee of another tenant",
        request: (c) => ({
          body: { month: "2020-01", employeeIds: [c.b.report.employeeId] },
        }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM timesheet_closures
          WHERE organization_id = ${c.b.orgId}`;
          expect(row?.count).toBe(1);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/time/closures/reopen",
    path: () => "/v1/time/closures/reopen",
    validBody: (c) => ({
      month: "2020-01",
      employeeId: c.a.report.employeeId,
      reason: "Fixture reopen",
    }),
    invalidBody: () => ({ month: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (result, c) =>
        expect(result).toMatchObject({
          employeeId: c.a.report.employeeId,
          status: "reopened",
        }),
    },
    crossTenant: [
      {
        label: "employee of another tenant",
        request: (c) => ({
          body: {
            month: "2020-01",
            employeeId: c.b.report.employeeId,
            reason: "Fixture reopen",
          },
        }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM timesheet_closures
          WHERE organization_id = ${c.b.orgId}`;
          expect(row?.count).toBe(1);
        },
      },
    ],
  });
});
