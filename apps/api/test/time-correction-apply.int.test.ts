import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  DayTimeEventsResponse,
  OfficialExportResponse,
  PeriodTimesheetResponse,
} from "@librehr/contracts";
import { TimeRepository, withTenant } from "@librehr/db";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";

// TIM-003/TIM-004/TIM-006: a correction that references the punch it
// replaces moves it earlier or later, an added punch fills a gap, and both
// mark the day as corrected in the official export. A session left without
// a clock-out stays visible as an anomaly on its day instead of vanishing.
const PERIOD = "startDate=2026-11-09&endDate=2026-11-12";
const sign = createTimeChainSigner(resolveTimeChainKey(undefined));

describe("approved corrections reach the timesheet and TIM-006", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      timeExport: { rateLimit: { windowMs: 60_000, max: 1000 } },
    });
    const { a } = ctx;
    await ctx.db
      .sql`UPDATE organizations SET timezone = 'Europe/Madrid' WHERE id = ${a.orgId}`;
    const res = await ctx.app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({
        employeeId: a.report.employeeId,
        name: "Office",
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
    await withTenant(ctx.db.sql, { organizationId: a.orgId }, async (tx) => {
      const repo = new TimeRepository();
      for (const [eventType, at] of [
        ["clock_in", "2026-11-09T08:00:00Z"],
        ["clock_out", "2026-11-09T16:00:00Z"],
        // Tuesday's clock-out is forgotten; Wednesday starts with a clock-in.
        ["clock_in", "2026-11-10T08:00:00Z"],
        ["clock_in", "2026-11-11T08:00:00Z"],
        ["clock_out", "2026-11-11T16:00:00Z"],
      ] as const) {
        await repo.appendEvent(tx, sign, {
          organizationId: a.orgId,
          employeeId: a.report.employeeId,
          eventType,
          occurredAt: new Date(at),
          source: "web",
          actorId: a.report.id,
        });
      }
    });
  }, 60000);

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  const timesheet = async () => {
    const res = await ctx.app.request(`/v1/time/timesheet?${PERIOD}`, {
      headers: as(ctx.a.report),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PeriodTimesheetResponse;
    return new Map(body.days.map((day) => [day.date, day]));
  };

  const exportRows = async () => {
    const res = await ctx.app.request(`/v1/time/export?${PERIOD}&locale=en`, {
      headers: as(ctx.a.report),
    });
    expect(res.status).toBe(200);
    const doc = (await res.json()) as OfficialExportResponse;
    const anomaly = doc.columns.indexOf("Anomaly");
    const corrected = doc.columns.indexOf("Corrected");
    return new Map(
      doc.rows.map((cells) => [
        cells[1],
        {
          sessions: cells[2],
          anomaly: cells[anomaly],
          corrected: cells[corrected],
        },
      ]),
    );
  };

  const propose = async (body: object) => {
    const res = await ctx.app.request("/v1/time/corrections", {
      method: "POST",
      headers: as(ctx.a.report, true),
      body: JSON.stringify({ reason: "Fixture correction", ...body }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  const approve = async (id: string) => {
    const res = await ctx.app.request(`/v1/time/corrections/${id}/decide`, {
      method: "POST",
      headers: as(ctx.a.manager, true),
      body: JSON.stringify({ decision: "approve", reason: "Checked" }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  };

  it("keeps a session closed by the next clock-in as an anomaly on its day", async () => {
    const days = await timesheet();
    const tuesday = days.get("2026-11-10")!;
    expect(tuesday.sessions).toHaveLength(1);
    expect(tuesday.sessions[0]).toMatchObject({ isOpen: false });
    expect(tuesday.sessions[0]?.clockOut).toBeUndefined();
    expect(tuesday.hasAnomaly).toBe(true);
    expect(days.get("2026-11-11")!.hasAnomaly).toBe(false);
    expect(days.get("2026-11-12")!.hasAnomaly).toBe(false);

    const rows = await exportRows();
    expect(rows.get("2026-11-10")).toEqual({
      sessions: "09:00-",
      anomaly: "Yes",
      corrected: "No",
    });
  });

  it("moves a clock-in earlier and a clock-out later through referenced corrections", async () => {
    const day = (await (
      await ctx.app.request("/v1/time/events?date=2026-11-09", {
        headers: as(ctx.a.report),
      })
    ).json()) as DayTimeEventsResponse;
    const [clockIn, clockOut] = day.events;
    expect(clockIn?.eventType).toBe("clock_in");
    expect(clockOut?.eventType).toBe("clock_out");

    await approve(
      await propose({
        refEventId: clockIn!.id,
        proposedEventType: "clock_in",
        proposedOccurredAt: "2026-11-09T07:30:00Z",
      }),
    );
    await approve(
      await propose({
        refEventId: clockOut!.id,
        proposedEventType: "clock_out",
        proposedOccurredAt: "2026-11-09T17:00:00Z",
      }),
    );

    const monday = (await timesheet()).get("2026-11-09")!;
    expect(monday.sessions).toHaveLength(1);
    expect(monday.totalWorkedMinutes).toBe(570);
    expect(monday.hasAnomaly).toBe(false);
    expect((await exportRows()).get("2026-11-09")).toEqual({
      sessions: "08:30-18:00",
      anomaly: "No",
      corrected: "Yes",
    });
  });

  it("fills a forgotten clock-out with an added punch and marks the day corrected", async () => {
    await approve(
      await propose({
        proposedEventType: "clock_out",
        proposedOccurredAt: "2026-11-10T16:00:00Z",
      }),
    );
    const tuesday = (await timesheet()).get("2026-11-10")!;
    expect(tuesday.totalWorkedMinutes).toBe(480);
    expect(tuesday.hasAnomaly).toBe(false);
    const rows = await exportRows();
    expect(rows.get("2026-11-10")).toEqual({
      sessions: "09:00-17:00",
      anomaly: "No",
      corrected: "Yes",
    });
    expect(rows.get("2026-11-11")?.corrected).toBe("No");
  });
});
