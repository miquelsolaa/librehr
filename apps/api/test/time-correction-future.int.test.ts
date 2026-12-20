import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TimeCorrectionRepository, withTenant } from "@librehr/db";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-003: a correction may not record a punch in the future beyond the
// clock tolerance. Once approved, a future punch would stay the employee's
// latest event and decide their clock status until that time came, with no
// way to clear it (time_events is append-only). Refused with a typed 422 on
// submission and again on approval (checked against the clock at decision time).
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe("corrections in the future (TIM-003)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const propose = (
    proposedOccurredAt: string,
    person: TwoTenantContext["a"]["report"] | null = ctx.a.report,
  ) =>
    ctx.app.request("/v1/time/corrections", {
      method: "POST",
      headers: person
        ? as(person, true)
        : { "content-type": "application/json" },
      body: JSON.stringify({
        proposedEventType: "clock_out",
        proposedOccurredAt,
        reason: "Forgot to clock out",
      }),
    });

  const decide = (
    id: string,
    person: TwoTenantContext["a"]["manager"] = ctx.a.manager,
    decision: "approve" | "reject" = "approve",
  ) =>
    ctx.app.request(`/v1/time/corrections/${id}/decide`, {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify({ decision, reason: "Checked" }),
    });

  // Stored directly, bypassing the submission check.
  const seedPending = (proposedOccurredAt: Date) =>
    withTenant(
      ctx.db.sql,
      { organizationId: ctx.a.orgId },
      async (tx) =>
        (
          await new TimeCorrectionRepository().create(tx, {
            employeeId: ctx.a.report.employeeId,
            refEventId: null,
            proposedEventType: "clock_out",
            proposedOccurredAt,
            reason: "Mistyped month",
          })
        ).id,
    );

  const eventsOfReport = async () =>
    (
      await ctx.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM time_events
        WHERE employee_id = ${ctx.a.report.employeeId}`
    )[0]!.n;

  it("refuses a future time on submission and stores nothing", async () => {
    const before = await ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM time_corrections
      WHERE employee_id = ${ctx.a.report.employeeId}`;
    const res = await propose(iso(30 * 24 * HOUR));
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await res.json()).toMatchObject({ code: "CORRECTION_IN_FUTURE" });
    const after = await ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM time_corrections
      WHERE employee_id = ${ctx.a.report.employeeId}`;
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it("accepts a past time and one within the clock tolerance", async () => {
    expect((await propose(iso(-2 * HOUR))).status).toBe(201);
    expect((await propose(iso(30_000))).status).toBe(201);
  });

  it("still validates the body first", async () => {
    const res = await propose("not-a-date");
    expect(res.status).toBe(400);
    expect(await res.json()).not.toMatchObject({
      code: "CORRECTION_IN_FUTURE",
    });
  });

  it("requires authentication", async () => {
    expect((await propose(iso(30 * 24 * HOUR), null)).status).toBe(401);
  });

  it("refuses to approve a stored future correction, which stays pending", async () => {
    const id = await seedPending(new Date(Date.now() + 30 * 24 * HOUR));
    const events = await eventsOfReport();
    const res = await decide(id);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "CORRECTION_IN_FUTURE" });
    expect(await eventsOfReport()).toBe(events);
    const [row] = await ctx.db.sql<{ status: string }[]>`
      SELECT status FROM time_corrections WHERE id = ${id}`;
    expect(row?.status).toBe("pending");
    // The approver can still reject it.
    expect((await decide(id, ctx.a.manager, "reject")).status).toBe(200);
  });

  it("approves a past correction", async () => {
    const id = await seedPending(new Date(Date.now() - 2 * HOUR));
    expect((await decide(id)).status).toBe(200);
  });

  it("checks permission before the time: a colleague gets 403", async () => {
    const id = await seedPending(new Date(Date.now() + 30 * 24 * HOUR));
    expect((await decide(id, ctx.a.peer)).status).toBe(403);
  });

  it("hides another tenant's correction: 404, not 422", async () => {
    const id = await seedPending(new Date(Date.now() + 30 * 24 * HOUR));
    expect((await decide(id, ctx.b.admin)).status).toBe(404);
  });
});
