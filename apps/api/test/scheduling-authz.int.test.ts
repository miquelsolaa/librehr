import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type KnownFailing,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// Scheduling: TIM-004/TIM-005 working-time schedules, TIM-005 shift
// templates, rotational patterns, rosters and swaps (shift planning is
// otherwise post-1.0, PRD N2), PRD section 8 "RLS tenant isolation verified
// by tests". Runs on the RLS-bound librehr_app pool.
const FOREIGN_PATTERN_TEMPLATE: KnownFailing = {
  issue: "https://github.com/miquelsolaa/librehr/issues/281",
  reason:
    "POST /shifts/patterns stores a step pointing at another tenant's shiftTemplateId (201)",
};

describe("scheduling authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    // Each tenant's fixture schedule is its default, so my-schedule answers.
    await ctx.db.sql`
      UPDATE schedules SET is_default = true
      WHERE id IN (${ctx.ra.scheduleId}, ${ctx.rb.scheduleId})`;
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
  const ids = (body: unknown) => (body as { id: string }[]).map((r) => r.id);
  /**
   * Every member reads these lists; only tenant A's rows come back. The
   * method and route stay literal at the call site for the route inventory.
   */
  const pinnedList = (
    spec: { method: "GET"; route: string },
    own: (c: TwoTenantContext) => string,
  ) =>
    describeEndpoint(get, {
      ...spec,
      path: () => spec.route,
      // Pinned today: no permission check, so every role (auditor included)
      // lists every row. Role rule tracked in https://github.com/miquelsolaa/librehr/issues/295
      allow: PERSONAS,
      deny: [],
      success: {
        status: 200,
        assert: (body, c) => expect(ids(body)).toContain(own(c)),
      },
      crossTenant: [
        {
          label: "list omits tenant B's rows",
          request: () => ({}),
          expect: 200,
        },
      ],
    });

  describe("schedules (TIM-004, TIM-005)", () => {
    pinnedList(
      { method: "GET", route: "/v1/schedules" },
      (c) => c.ra.scheduleId,
    );

    describeEndpoint(get, {
      method: "GET",
      route: "/v1/schedules/my-schedule",
      path: () => "/v1/schedules/my-schedule",
      allow: PERSONAS,
      deny: [],
      success: {
        status: 200,
        assert: (body, c) =>
          expect(body).toMatchObject({ schedule: { id: c.ra.scheduleId } }),
      },
      crossTenant: [
        {
          label: "resolves tenant A's default, never B's",
          request: () => ({}),
          expect: 200,
        },
      ],
    });

    const rules = Array.from({ length: 7 }, (_, i) => ({
      dayOfWeek: i + 1,
      expectedHours: i < 5 ? 8 : 0,
      breakMinutes: 30,
    }));
    const assignment = (employeeId: string) => ({
      employeeId,
      name: "Matrix schedule",
      effectiveFrom: "2030-01-01",
      minimumDailyRestHours: 12,
      rules,
    });
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/schedules/assignments",
      path: () => "/v1/schedules/assignments",
      validBody: (c) => assignment(c.a.peer.employeeId),
      invalidBody: (c) => ({
        ...assignment(c.a.peer.employeeId),
        rules: rules.slice(1),
      }),
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) =>
          expect(body).toMatchObject({ id: expect.any(String) }),
      },
      crossTenant: [
        {
          label: "employee of tenant B",
          request: (c) => ({ body: assignment(c.b.report.employeeId) }),
          verify: async (c) => {
            expect(await rowsIn("employee_schedules", c.b.orgId)).toBe(0);
            expect(await rowsIn("schedules", c.b.orgId)).toBe(1);
          },
        },
      ],
    });

    it("rejects malformed JSON with 400", async () => {
      const res = await ctx.app.request("/v1/schedules/assignments", {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: "{",
      });
      expect(res.status).toBe(400);
    });
  });

  describe("shift templates (TIM-005)", () => {
    pinnedList(
      { method: "GET", route: "/v1/shifts/templates" },
      (c) => c.ra.shiftTemplateId,
    );

    let code = 0;
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/shifts/templates",
      path: () => "/v1/shifts/templates",
      validBody: () => ({
        name: "Matrix shift",
        code: `MX${code++}`,
        startTime: "09:00",
        endTime: "17:00",
      }),
      invalidBody: () => ({ name: "Matrix shift", code: "MX", startTime: "9" }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) => expect(body).toMatchObject({ name: "Matrix shift" }),
      },
      crossTenant: [
        {
          label: "creates in tenant A only",
          request: () => ({}),
          expect: 201,
          verify: async (c) => {
            expect(await rowsIn("shift_templates", c.b.orgId)).toBe(1);
          },
        },
      ],
    });
  });

  describe("shift patterns (TIM-005)", () => {
    pinnedList(
      { method: "GET", route: "/v1/shifts/patterns" },
      (c) => c.ra.shiftPatternId,
    );

    const pattern = (shiftTemplateId: string) => ({
      name: "Matrix pattern",
      cycleDays: 2,
      steps: [
        { stepOrder: 0, shiftTemplateId, isRest: false },
        { stepOrder: 1, isRest: true },
      ],
    });
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/shifts/patterns",
      path: () => "/v1/shifts/patterns",
      validBody: (c) => pattern(c.ra.shiftTemplateId),
      invalidBody: (c) => ({ ...pattern(c.ra.shiftTemplateId), cycleDays: 0 }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) =>
          expect(body).toMatchObject({ name: "Matrix pattern", cycleDays: 2 }),
      },
      crossTenant: [
        {
          label: "step with tenant B's shiftTemplateId",
          request: (c) => ({ body: pattern(c.rb.shiftTemplateId) }),
          knownFailing: FOREIGN_PATTERN_TEMPLATE,
          verify: async (c) => {
            // Only B's own fixture step points at B's template.
            const refs = await count(c.db.sql<{ n: number }[]>`
              SELECT count(*)::int AS n FROM shift_pattern_steps
              WHERE shift_template_id = ${c.rb.shiftTemplateId}`);
            expect(refs).toBe(1);
          },
        },
      ],
    });
  });

  describe("generate roster (TIM-005)", () => {
    const roster = (patternId: string, employeeId: string) => ({
      patternId,
      anchorDate: "2030-03-04",
      startDate: "2030-03-04",
      endDate: "2030-03-10",
      employeeIds: [employeeId],
    });
    /** B has no roster, and nothing in A uses B's template. */
    const bRosterUntouched = async (c: TwoTenantContext) => {
      expect(await rowsIn("shift_assignments", c.b.orgId)).toBe(0);
      const refs = await count(c.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM shift_assignments
        WHERE shift_template_id = ${c.rb.shiftTemplateId}`);
      expect(refs).toBe(0);
    };

    // Rostering follows time.record.correct: admin for the org, the manager
    // for direct reports; employees and the auditor never.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/shifts/generate-roster",
      path: () => "/v1/shifts/generate-roster",
      validBody: (c) => roster(c.ra.shiftPatternId, c.a.report.employeeId),
      invalidBody: (c) => ({
        ...roster(c.ra.shiftPatternId, c.a.report.employeeId),
        employeeIds: ["not-a-uuid"],
      }),
      malformedJson: true,
      allow: ["admin", "manager"],
      deny: ["report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) =>
          expect(body).toMatchObject({ count: 7, daysGenerated: 7 }),
      },
      crossTenant: [
        {
          label: "pattern of tenant B",
          request: (c) => ({
            body: roster(c.rb.shiftPatternId, c.a.report.employeeId),
          }),
          verify: bRosterUntouched,
        },
        ...(["admin", "manager"] as const).map((who) => ({
          label: `employee of tenant B as ${who}`,
          as: who,
          request: (c: TwoTenantContext) => ({
            body: roster(c.ra.shiftPatternId, c.b.report.employeeId),
          }),
          verify: bRosterUntouched,
        })),
      ],
    });
  });

  describe("shift swaps (TIM-005)", () => {
    const swap = (targetEmployeeId: string) => ({
      targetEmployeeId,
      requesterDate: "2030-04-01",
      targetDate: "2030-04-02",
    });
    // Any member with an employee profile may ask for a swap. The auditor is
    // pinned as allowed today: seedScopedOrg gives it a legacy employee row
    // (https://github.com/miquelsolaa/librehr/issues/295). The admin is the target, so it is checked below.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/shifts/swaps",
      path: () => "/v1/shifts/swaps",
      validBody: (c) => swap(c.a.admin.employeeId),
      invalidBody: (c) => ({ ...swap(c.a.admin.employeeId), targetDate: "x" }),
      malformedJson: true,
      allow: ["manager", "report", "peer", "auditor"],
      deny: [],
      success: {
        status: 201,
        assert: (body, c, who) =>
          expect(body).toMatchObject({
            requesterId: who.employeeId,
            targetEmployeeId: c.a.admin.employeeId,
            status: "pending",
          }),
      },
      crossTenant: (["report", "admin"] as const).map((who) => ({
        label: `target of tenant B as ${who}`,
        as: who,
        request: (c: TwoTenantContext) => ({
          body: swap(c.b.report.employeeId),
        }),
        verify: async (c: TwoTenantContext) => {
          expect(await rowsIn("shift_swaps", c.b.orgId)).toBe(0);
          const refs = await count(c.db.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM shift_swaps
            WHERE target_employee_id = ${c.b.report.employeeId}`);
          expect(refs).toBe(0);
        },
      })),
    });

    it("lets the admin request a swap with a peer", async () => {
      const res = await ctx.app.request("/v1/shifts/swaps", {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify(swap(ctx.a.peer.employeeId)),
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({
        requesterId: ctx.a.admin.employeeId,
      });
    });
  });
});
