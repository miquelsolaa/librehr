import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DayTimeEventsResponse } from "@librehr/contracts";
import { computeEventHashV2 } from "@librehr/core";
import { TimeRepository, withTenant } from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-003: the correction form lists the caller's own punches of a day so a
// correction can reference the punch it replaces. Self only, in every tenant.
const DAY = "2030-01-02";
const sign = (link: Parameters<typeof computeEventHashV2>[1]) =>
  computeEventHashV2("fixture-chain-key-with-32-characters", link);

describe("day punches for corrections (TIM-003)", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  const ids: Record<string, string> = {};

  const punch = (
    tenant: "a" | "b",
    who: "admin" | "manager" | "report" | "peer",
    eventType: "clock_in" | "clock_out",
    at: string,
    extra: { refEventId?: string; source?: "manual" } = {},
  ) => {
    const org = ctx[tenant];
    return withTenant(ctx.db.sql, { organizationId: org.orgId }, async (tx) =>
      new TimeRepository().appendEvent(tx, sign, {
        organizationId: org.orgId,
        employeeId: org[who].employeeId,
        eventType,
        occurredAt: new Date(at),
        source: extra.source ?? "web",
        actorId: org[who].id,
        refEventId: extra.refEventId,
      }),
    );
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const who of ["admin", "manager", "report", "peer"] as const) {
      ids[who] = (await punch("a", who, "clock_in", `${DAY}T08:00:00Z`)).id;
    }
    const out = await punch("a", "report", "clock_out", `${DAY}T15:00:00Z`);
    ids["reportOut"] = out.id;
    // An approved correction moved the clock-out later.
    ids["reportOutFixed"] = (
      await punch("a", "report", "clock_out", `${DAY}T16:30:00Z`, {
        refEventId: out.id,
        source: "manual",
      })
    ).id;
    await punch("a", "report", "clock_in", "2030-01-03T08:00:00Z");
    ids["foreign"] = (
      await punch("b", "report", "clock_in", `${DAY}T09:00:00Z`)
    ).id;
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const dayOf = async (
    who: "admin" | "manager" | "report" | "peer",
    query = `date=${DAY}`,
  ) => ctx.app.request(`/v1/time/events?${query}`, { headers: as(ctx.a[who]) });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/time/events",
    path: () => `/v1/time/events?date=${DAY}`,
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body, _c, who) => {
        const doc = body as DayTimeEventsResponse;
        expect(doc.date).toBe(DAY);
        expect(doc.events[0]).toMatchObject({
          eventType: "clock_in",
          occurredAt: `${DAY}T08:00:00.000Z`,
          corrected: false,
        });
        const persona = (["admin", "manager", "report", "peer"] as const).find(
          (p) => ctx.a[p].id === who.id,
        );
        expect(doc.events[0]?.id).toBe(persona ? ids[persona] : "none");
      },
    },
    crossTenant: [
      {
        label:
          "injected tenant and employee are ignored on the self-only route",
        request: (c) => ({
          path: `/v1/time/events?date=${DAY}&organizationId=${c.b.orgId}&employeeId=${c.b.report.employeeId}`,
        }),
        as: "report",
        expect: 200,
      },
    ],
  });

  it("lists the day's effective punches, a corrected one once with its new time", async () => {
    const res = await dayOf("report");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as DayTimeEventsResponse;
    expect(doc.events).toEqual([
      {
        id: ids["report"],
        eventType: "clock_in",
        occurredAt: `${DAY}T08:00:00.000Z`,
        source: "web",
        corrected: false,
      },
      {
        id: ids["reportOutFixed"],
        eventType: "clock_out",
        occurredAt: `${DAY}T16:30:00.000Z`,
        source: "manual",
        corrected: true,
      },
    ]);
  });

  it("never lists a colleague's punches", async () => {
    const doc = (await (await dayOf("peer")).json()) as DayTimeEventsResponse;
    expect(doc.events.map((e) => e.id)).toEqual([ids["peer"]]);
  });

  it("rejects a missing or invalid date", async () => {
    expect((await dayOf("report", "")).status).toBe(400);
    expect((await dayOf("report", "date=2030-02-30")).status).toBe(400);
  });
});
