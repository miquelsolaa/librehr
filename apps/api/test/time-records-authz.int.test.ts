import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const CLOCK_ROLES = ["admin", "manager", "report", "peer"] as const;
const READERS_OF_REPORT = ["admin", "manager", "report", "auditor"] as const;
const PERIOD = "startDate=2026-02-02&endDate=2026-02-02";

describe("time record authorization (TIM-001, TIM-004, TIM-008, TIM-011, TIM-012)", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const res = await ctx.app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        employeeId: ctx.a.report.employeeId,
        name: "Time matrix office",
        effectiveFrom: "2026-01-01",
        minimumDailyRestHours: 12,
        rules: Array.from({ length: 7 }, (_, i) => ({
          dayOfWeek: i + 1,
          expectedHours: i < 5 ? 8 : 0,
          breakMinutes: 0,
        })),
      }),
    });
    expect(res.status, await res.text()).toBe(201);

    await ctx.db.sql`
      INSERT INTO time_bank_records
        (organization_id, employee_id, type, minutes, reference_date, actor_id)
      VALUES
        (${ctx.a.orgId}, ${ctx.a.report.employeeId}, 'manual_adjustment', 45, '2026-02-02', ${ctx.a.admin.id}),
        (${ctx.b.orgId}, ${ctx.b.report.employeeId}, 'manual_adjustment', 80, '2026-02-02', ${ctx.b.admin.id})`;

    const punch = await ctx.app.request("/v1/time/clock", {
      method: "POST",
      headers: as(ctx.b.report, true),
      body: JSON.stringify({ eventType: "clock_in" }),
    });
    expect(punch.status, await punch.text()).toBe(201);

    // New inspector invitations create an account without a staff record.
    await ctx.db.sql`
      UPDATE employees SET user_id = NULL WHERE id = ${ctx.a.auditor.employeeId}`;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  const unchangedPunches = async (c: TwoTenantContext) => {
    const rows = await c.db.sql<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM time_events
      WHERE organization_id IN (${c.a.orgId}, ${c.b.orgId})`;
    expect(rows).toEqual([{ count: CLOCK_ROLES.length + 1 }]);
  };

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/time/clock",
    path: () => "/v1/time/clock",
    validBody: () => ({ eventType: "clock_in" }),
    invalidBody: () => ({
      eventType: "clock_in",
      expectedActor: { userId: "invalid" },
    }),
    malformedJson: true,
    allow: CLOCK_ROLES,
    deny: ["auditor"],
    success: {
      status: 201,
      assert: (body, _c, who) =>
        expect(body).toMatchObject({
          actorId: who.id,
          employeeId: who.employeeId,
          eventType: "clock_in",
        }),
    },
    crossTenant: [
      {
        label: "queued punch from tenant B under tenant A's session",
        request: (c) => ({
          body: {
            eventType: "clock_out",
            expectedActor: { userId: c.b.report.id, organizationId: c.b.orgId },
          },
        }),
        as: "report",
        expect: 403,
        verify: unchangedPunches,
      },
      {
        label: "same user id paired with another organization",
        request: (c) => ({
          body: {
            eventType: "clock_out",
            expectedActor: { userId: c.a.report.id, organizationId: c.b.orgId },
          },
        }),
        as: "report",
        expect: 403,
        verify: unchangedPunches,
      },
      {
        label: "different user in the same organization",
        request: (c) => ({
          body: {
            eventType: "clock_out",
            expectedActor: { userId: c.a.peer.id, organizationId: c.a.orgId },
          },
        }),
        as: "report",
        expect: 403,
        verify: unchangedPunches,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/current-status",
    path: () => "/v1/time/current-status",
    allow: CLOCK_ROLES,
    deny: [],
    success: {
      status: 200,
      assert: (body, _c, who) =>
        expect(body).toMatchObject({
          status: "clocked_in",
          lastEvent: { actorId: who.id, employeeId: who.employeeId },
        }),
    },
    crossTenant: [
      {
        label:
          "injected tenant and employee are ignored on the self-only route",
        request: (c) => ({
          path: `/v1/time/current-status?organizationId=${c.b.orgId}&employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  it("finds no self clock for an auditor without an employee record", async () => {
    const res = await ctx.app.request("/v1/time/current-status", {
      headers: as(ctx.a.auditor),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "EMPLOYEE_NOT_FOUND" });
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/timesheet",
    path: (c) =>
      `/v1/time/timesheet?${PERIOD}&employeeId=${c.a.report.employeeId}`,
    allow: READERS_OF_REPORT,
    deny: ["peer"],
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign employee timesheet",
        request: (c) => ({
          path: `/v1/time/timesheet?${PERIOD}&employeeId=${c.b.report.employeeId}`,
        }),
      },
      {
        label: "foreign employee timesheet requested by an inspector",
        request: (c) => ({
          path: `/v1/time/timesheet?${PERIOD}&employeeId=${c.b.report.employeeId}`,
        }),
        as: "auditor",
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/time-bank",
    path: (c) => `/v1/time/time-bank?employeeId=${c.a.report.employeeId}`,
    allow: READERS_OF_REPORT,
    deny: ["peer"],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toMatchObject({
          records: [{ employeeId: c.a.report.employeeId, minutes: 45 }],
        }),
    },
    crossTenant: [
      {
        label: "foreign employee time bank",
        request: (c) => ({
          path: `/v1/time/time-bank?employeeId=${c.b.report.employeeId}`,
        }),
      },
    ],
  });
});
