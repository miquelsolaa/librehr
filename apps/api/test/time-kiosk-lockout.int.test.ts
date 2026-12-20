import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashKioskPin } from "@librehr/core";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-010: the PIN lockout budget (five failures by default) belongs to the
// employee, not to each way of typing them. Keyed on the typed identifier it
// was tripled: five guesses by email, five by badge, five by id.
const PIN = "4826";
const WRONG = "0000";

describe("kiosk PIN lockout key (TIM-010)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const hash = await hashKioskPin(PIN);
    for (const [person, badge] of [
      [ctx.a.report, "LOCK-1"],
      [ctx.a.peer, "LOCK-2"],
    ] as const) {
      await ctx.db.sql`
        UPDATE employees
        SET pin_hash = ${hash}, pin_salt = NULL, badge_id = ${badge}
        WHERE id = ${person.employeeId}`;
    }
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const post = (identifier: string, pin: string) =>
    ctx.app.request("/v1/time/kiosk/clock", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({ identifier, pin, eventType: "clock_in" }),
    });
  const identifiersOf = (person: FixturePerson, badge: string) => [
    person.email,
    badge,
    person.employeeId,
  ];

  it("shares one failure budget across an employee's identifiers", async () => {
    const [email, badge, id] = identifiersOf(ctx.a.report, "LOCK-1");
    for (const identifier of [email, email, badge, badge, id]) {
      expect((await post(identifier ?? "", WRONG)).status).toBe(401);
    }
    // Five failures are spent: every identifier of the employee is locked,
    // even with the correct PIN and even one that was never mistyped.
    for (const identifier of [email, badge, id]) {
      const res = await post(identifier ?? "", PIN);
      expect(res.status).toBe(429);
      const retryAfter = Number(res.headers.get("Retry-After"));
      expect(retryAfter).toBeGreaterThan(0);
      // The browser cannot read Retry-After cross-origin, so the kiosk
      // screen gets the wait in the body too.
      expect(await res.json()).toMatchObject({
        code: "KIOSK_LOCKED",
        retryAfterSeconds: retryAfter,
      });
    }
  });

  it("clears the shared budget after a correct PIN", async () => {
    const [email, badge, id] = identifiersOf(ctx.a.peer, "LOCK-2");
    // Three before and three after: six failures only pass if the correct
    // PIN in between cleared the count (the site-wide IP budget is 20).
    for (const identifier of [email, badge, id]) {
      expect((await post(identifier ?? "", WRONG)).status).toBe(401);
    }
    expect((await post(badge ?? "", PIN)).status).toBe(200);
    for (const identifier of [email, badge, id]) {
      expect((await post(identifier ?? "", WRONG)).status).toBe(401);
    }
  });

  it("still limits an identifier that does not resolve", async () => {
    const unknown = "nobody-lockout@fixture.invalid";
    for (let i = 0; i < 5; i++) {
      expect((await post(unknown, WRONG)).status).toBe(401);
    }
    expect((await post(unknown, WRONG)).status).toBe(429);
    // Another unknown identifier has its own budget.
    expect((await post("someone-else@fixture.invalid", WRONG)).status).toBe(
      401,
    );
  });

  it("answers a wrong PIN exactly like an unknown identifier", async () => {
    const known = await post(ctx.a.manager.email, WRONG);
    const unknown = await post("ghost-lockout@fixture.invalid", WRONG);
    expect(known.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await known.json()).toEqual(await unknown.json());
    expect([...known.headers.keys()].sort()).toEqual(
      [...unknown.headers.keys()].sort(),
    );
  });
});
