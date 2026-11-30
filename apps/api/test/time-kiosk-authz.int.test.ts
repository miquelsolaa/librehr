import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashKioskPin } from "@librehr/core";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-010 kiosk clocking and TIM-012 time bank, PRD section 8 "RLS tenant
// isolation verified by tests". Runs on the RLS-bound librehr_app pool with
// the isolated rate-limit store of bootTwoTenantApp, so kiosk lockouts and
// IP counters never leak in from other suites. The kiosk lookup
// (findByIdentifier) has no organization predicate and relies on RLS alone,
// which is exactly what the cross-tenant cases below prove.
const PIN = "4826";

describe("time kiosk and time bank authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const hash = await hashKioskPin(PIN);
    // Both tenants' reports share the PIN, so a cross-tenant clock would
    // pass the PIN check if the lookup ever found tenant B's row.
    await ctx.db.sql`
      UPDATE employees SET pin_hash = ${hash}, pin_salt = NULL
      WHERE id IN (${ctx.a.report.employeeId}, ${ctx.b.report.employeeId})`;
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

  describe("kiosk clock (TIM-010)", () => {
    const clock = (identifier: string, pin = PIN) => ({
      identifier,
      pin,
      eventType: "clock_in",
    });
    /** Nothing was clocked or audited in tenant B. */
    const bUntouched = async (c: TwoTenantContext) => {
      expect(await rowsIn("time_events", c.b.orgId)).toBe(0);
      const audits = await count(c.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM audit_log
        WHERE action = 'time.kiosk_clock'
          AND metadata->>'employeeId' = ${c.b.report.employeeId}`);
      expect(audits).toBe(0);
    };

    // Only a session holding time.kiosk (organization scope) may operate a
    // kiosk; the permission is checked before the body is read.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/time/kiosk/clock",
      path: () => "/v1/time/kiosk/clock",
      validBody: (c) => clock(c.a.report.email),
      invalidBody: (c) => clock(c.a.report.email, "1"),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 200,
        assert: (body) =>
          expect(body).toMatchObject({
            success: true,
            eventType: "clock_in",
            newStatus: "clocked_in",
          }),
      },
      crossTenant: [
        {
          label: "email of tenant B's employee with the right PIN",
          request: (c) => ({ body: clock(c.b.report.email) }),
          expect: 401,
          verify: bUntouched,
        },
        {
          label: "id of tenant B's employee with the right PIN",
          request: (c) => ({ body: clock(c.b.report.employeeId) }),
          expect: 401,
          verify: bUntouched,
        },
      ],
    });

    it("answers tenant B's identifier exactly like an unknown one", async () => {
      const post = (identifier: string) =>
        ctx.app.request("/v1/time/kiosk/clock", {
          method: "POST",
          headers: as(ctx.a.admin, true),
          body: JSON.stringify(clock(identifier)),
        });
      const foreign = await post(ctx.b.report.email);
      const unknown = await post("nobody@fixture.invalid");
      expect(foreign.status).toBe(401);
      expect(await foreign.json()).toEqual(await unknown.json());
    });
  });

  describe("time bank entries (TIM-012)", () => {
    const entry = (employeeId: string) => ({
      employeeId,
      type: "overtime_accrual",
      minutes: 90,
      referenceDate: "2030-05-06",
    });

    // time.record.correct: admin for the organization, the manager for
    // direct reports. The body is validated before the role check, so the
    // 403 cases send a valid body.
    describeEndpoint(get, {
      method: "POST",
      route: "/v1/time/time-bank/entries",
      path: () => "/v1/time/time-bank/entries",
      validBody: (c) => entry(c.a.report.employeeId),
      invalidBody: (c) => ({ ...entry(c.a.report.employeeId), minutes: 1.5 }),
      allow: ["admin", "manager"],
      deny: ["report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body, c) =>
          expect(body).toMatchObject({
            employeeId: c.a.report.employeeId,
            minutes: 90,
          }),
      },
      crossTenant: (["admin", "manager"] as const).map((who) => ({
        label: `employee of tenant B as ${who}`,
        as: who,
        request: (c: TwoTenantContext) => ({
          body: entry(c.b.report.employeeId),
        }),
        verify: async (c: TwoTenantContext) => {
          expect(await rowsIn("time_bank_records", c.b.orgId)).toBe(0);
          const refs = await count(c.db.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM time_bank_records
            WHERE employee_id = ${c.b.report.employeeId}`);
          expect(refs).toBe(0);
        },
      })),
    });

    it("refuses a manager an employee outside their reports", async () => {
      const res = await ctx.app.request("/v1/time/time-bank/entries", {
        method: "POST",
        headers: as(ctx.a.manager, true),
        body: JSON.stringify(entry(ctx.a.peer.employeeId)),
      });
      expect(res.status).toBe(403);
      const rows = await count(ctx.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM time_bank_records
        WHERE employee_id = ${ctx.a.peer.employeeId}`);
      expect(rows).toBe(0);
    });

    it("rejects malformed JSON with 400", async () => {
      const res = await ctx.app.request("/v1/time/time-bank/entries", {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: "{",
      });
      expect(res.status).toBe(400);
    });
  });
});
