import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashKioskPin } from "@librehr/core";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";
import { TimeRepository, withTenant } from "@librehr/db";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";

// TIM-001/TIM-010: the web clock and the kiosk refuse a punch that is
// invalid for the employee's current status (a second clock-in, a clock-in
// while on a break, ending a break that never started). Recording one left
// a session without an end that the timesheet and TIM-006 export lost.
const PIN = "5931";

describe("clock transitions (TIM-001, TIM-010)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const hash = await hashKioskPin(PIN);
    await ctx.db.sql`
      UPDATE employees SET pin_hash = ${hash}, pin_salt = NULL
      WHERE id = ${ctx.a.peer.employeeId}`;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const clock = (who: FixturePerson, eventType: string, occurredAt?: string) =>
    ctx.app.request("/v1/time/clock", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({
        eventType,
        ...(occurredAt ? { occurredAt } : {}),
      }),
    });
  const kiosk = (eventType: string) =>
    ctx.app.request("/v1/time/kiosk/clock", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        identifier: ctx.a.peer.email,
        pin: PIN,
        eventType,
      }),
    });
  const status = async (who: FixturePerson) =>
    (
      (await (
        await ctx.app.request("/v1/time/current-status", {
          headers: as(who),
        })
      ).json()) as { status: string }
    ).status;
  const punches = async (who: FixturePerson) =>
    (
      await ctx.db.sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM time_events
        WHERE employee_id = ${who.employeeId}`
    )[0]?.count;

  const expectRefused = async (
    res: Response,
    currentStatus: string,
    attempted: string,
  ) => {
    expect(res.status).toBe(409);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await res.json()).toMatchObject({
      code: "INVALID_CLOCK_TRANSITION",
      currentStatus,
      attempted,
    });
  };

  it("walks the web clock through a day and refuses every invalid punch", async () => {
    const who = ctx.a.report;
    await expectRefused(
      await clock(who, "clock_out"),
      "clocked_out",
      "clock_out",
    );
    await expectRefused(
      await clock(who, "break_end"),
      "clocked_out",
      "break_end",
    );
    expect((await clock(who, "clock_in")).status).toBe(201);
    await expectRefused(await clock(who, "clock_in"), "clocked_in", "clock_in");
    await expectRefused(
      await clock(who, "break_end"),
      "clocked_in",
      "break_end",
    );
    expect((await clock(who, "break_start")).status).toBe(201);
    expect(await status(who)).toBe("on_break");
    await expectRefused(await clock(who, "clock_in"), "on_break", "clock_in");
    await expectRefused(
      await clock(who, "break_start"),
      "on_break",
      "break_start",
    );
    expect((await clock(who, "break_end")).status).toBe(201);
    expect((await clock(who, "clock_out")).status).toBe(201);
    expect(await status(who)).toBe("clocked_out");
    // Only the four valid punches were stored.
    expect(await punches(who)).toBe(4);
  });

  it("still answers a replayed punch with the stored event after the status moved on", async () => {
    const who = ctx.a.manager;
    const at = new Date().toISOString();
    expect((await clock(who, "clock_in", at)).status).toBe(201);
    expect((await clock(who, "clock_out")).status).toBe(201);
    // The offline queue resends the clock-in whose response it lost.
    expect((await clock(who, "clock_in", at)).status).toBe(200);
    // A new client-dated punch is still checked.
    await expectRefused(
      await clock(who, "break_start", new Date().toISOString()),
      "clocked_out",
      "break_start",
    );
    expect(await punches(who)).toBe(2);
  });

  it("records a break at the kiosk, ends it, and refuses a clock-in while on a break", async () => {
    const start = await kiosk("clock_in");
    expect(start.status).toBe(200);
    expect(await start.json()).toMatchObject({
      eventType: "clock_in",
      newStatus: "clocked_in",
    });
    const pause = await kiosk("break_start");
    expect(await pause.json()).toMatchObject({ newStatus: "on_break" });
    await expectRefused(await kiosk("clock_in"), "on_break", "clock_in");
    const resume = await kiosk("break_end");
    expect(resume.status).toBe(200);
    expect(await resume.json()).toMatchObject({
      eventType: "break_end",
      newStatus: "clocked_in",
    });
    expect(await status(ctx.a.peer)).toBe("clocked_in");
    // The web clock sees the same status the kiosk left.
    await expectRefused(
      await clock(ctx.a.peer, "clock_in"),
      "clocked_in",
      "clock_in",
    );
    expect(await punches(ctx.a.peer)).toBe(3);
  });

  it("does not spend the PIN budget on a refused action", async () => {
    // The IP budget is 20 and the employee's is 5: six refusals after a
    // correct PIN would lock the employee if they counted as failures.
    for (let i = 0; i < 6; i++) {
      expect((await kiosk("break_end")).status).toBe(409);
    }
    expect((await kiosk("clock_out")).status).toBe(200);
  });

  it("still lets an employee clock when a stored correction cannot be resolved", async () => {
    // A legacy row naming a colleague's punch: the timesheet reports it, but
    // it must not block clocking. The latest stored punch decides.
    const { a } = ctx;
    const sign = createTimeChainSigner(resolveTimeChainKey(undefined));
    await withTenant(ctx.db.sql, { organizationId: a.orgId }, async (tx) => {
      const repo = new TimeRepository();
      const foreign = await repo.appendEvent(tx, sign, {
        organizationId: a.orgId,
        employeeId: a.manager.employeeId,
        eventType: "clock_in",
        occurredAt: new Date(Date.now() - 60_000),
        source: "web",
        actorId: a.manager.id,
      });
      await repo.appendEvent(tx, sign, {
        organizationId: a.orgId,
        employeeId: a.admin.employeeId,
        eventType: "clock_out",
        occurredAt: new Date(Date.now() - 30_000),
        source: "import",
        actorId: a.admin.id,
        refEventId: foreign.id,
      });
    });
    expect(await status(a.admin)).toBe("clocked_out");
    expect((await clock(a.admin, "clock_in")).status).toBe(201);
  });
});
