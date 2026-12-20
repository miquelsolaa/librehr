import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { TimeRepository, withTenant } from "@librehr/db";
import type {
  OfficialExportResponse,
  PeriodTimesheetResponse,
} from "@librehr/contracts";
import { createApp } from "../src/app.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// TIM-005: the timesheet's insufficient_rest anomaly requires the rest of the
// schedule in force (employee assignment, else the organization default),
// else the organization's working-time policy: the same precedence as the
// roster warnings, in the time page, the month-close snapshot and the TIM-006
// export. Both employees rest 10 h between Monday and Tuesday.
const WEEK = "startDate=2026-11-02&endDate=2026-11-04";
const ANOMALY = 7;

describe("timesheet rest anomaly and the working-time policy (TIM-005)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let formerId: string;

  const setPolicyRest = async (
    person: FixturePerson,
    minimumDailyRestHours: number,
  ) => {
    const res = await app.request("/v1/settings/working-time", {
      method: "PATCH",
      headers: as(person, true),
      body: JSON.stringify({ minimumDailyRestHours }),
    });
    expect(res.status).toBe(200);
  };
  const exportedTuesday = async (employeeId: string) => {
    const res = await app.request(
      `/v1/time/export?${WEEK}&employeeId=${employeeId}&locale=en`,
      { headers: as(a.manager) },
    );
    expect(res.status).toBe(200);
    const doc = (await res.json()) as OfficialExportResponse;
    expect(doc.columns[ANOMALY]).toBe("Anomaly");
    return doc.rows.find((cells) => cells[1] === "2026-11-03")?.[ANOMALY];
  };
  const tuesdayAnomalies = async () => {
    const res = await app.request(`/v1/time/timesheet?${WEEK}`, {
      headers: as(a.report),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PeriodTimesheetResponse;
    return body.days.find((day) => day.date === "2026-11-03")?.anomalies;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "trp-a");
    b = await seedScopedOrg(db.sql, "trp-b");
    await db.sql`UPDATE organizations SET timezone = 'Europe/Madrid' WHERE id = ${a.orgId}`;
    app = createApp({
      sql: await db.appSql(),
      rateLimitStore: isolatedRateLimitStore(await db.appSql()),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
      timeExport: { rateLimit: { windowMs: 60_000, max: 1000 } },
    });
    // The report's schedule requires 12 h of rest.
    const assigned = await app.request("/v1/schedules/assignments", {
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
    expect(assigned.status).toBe(201);
    // A direct report whose employment ended before the period and who has
    // no schedule at all (nor does the organization): only the policy
    // decides the rest the work clocked after leaving needed.
    const [former] = await db.sql<{ id: string }[]>`
      INSERT INTO employees (organization_id, manager_id, first_name, last_name, email)
      VALUES (${a.orgId}, ${a.manager.employeeId}, 'Fixture', 'Former',
              'former-trp@fixture.invalid')
      RETURNING id`;
    formerId = former!.id;
    await db.sql`
      INSERT INTO employments (organization_id, employee_id, job_title, start_date, end_date)
      VALUES (${a.orgId}, ${formerId}, 'Employee', '2025-01-01', '2026-06-30')`;

    const sign = createTimeChainSigner(resolveTimeChainKey(undefined));
    await withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      const repo = new TimeRepository();
      for (const employeeId of [a.report.employeeId, formerId]) {
        // Monday 09:00-20:00, Tuesday 06:00-14:00 Madrid: 10 h of rest.
        for (const [eventType, at] of [
          ["clock_in", "2026-11-02T08:00:00Z"],
          ["clock_out", "2026-11-02T19:00:00Z"],
          ["clock_in", "2026-11-03T05:00:00Z"],
          ["clock_out", "2026-11-03T13:00:00Z"],
        ] as const) {
          await repo.appendEvent(tx, sign, {
            organizationId: a.orgId,
            employeeId,
            eventType,
            occurredAt: new Date(at),
            source: "web",
            actorId: a.manager.id,
          });
        }
      }
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("uses the statutory 12 h while no policy is stored", async () => {
    expect(await exportedTuesday(formerId)).toBe("Yes");
  });

  it("ignores another organization's policy", async () => {
    await setPolicyRest(b.admin, 9);
    expect(await exportedTuesday(formerId)).toBe("Yes");
  });

  it("follows a change of the organization's policy when no schedule applies", async () => {
    await setPolicyRest(a.admin, 9);
    expect(await exportedTuesday(formerId)).toBe("No");
    await setPolicyRest(a.admin, 11);
    expect(await exportedTuesday(formerId)).toBe("Yes");
    await setPolicyRest(a.admin, 9);
    expect(await exportedTuesday(formerId)).toBe("No");
  });

  it("keeps the schedule's rest ahead of the policy everywhere", async () => {
    // Policy at 9 h from the previous test; the schedule still asks 12 h.
    expect(await tuesdayAnomalies()).toEqual(["insufficient_rest"]);
    expect(await exportedTuesday(a.report.employeeId)).toBe("Yes");
    const closed = await app.request("/v1/time/closures", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({
        month: "2026-11",
        employeeIds: [a.report.employeeId],
      }),
    });
    expect(closed.status).toBe(200);
    // The stored snapshot keeps each day's anomalies.
    const [row] = await db.sql<
      { totals: { days: { date: string; anomalies: string[] }[] } }[]
    >`SELECT totals FROM timesheet_closures
      WHERE employee_id = ${a.report.employeeId} AND action = 'close'`;
    expect(
      row?.totals.days.find((day) => day.date === "2026-11-03")?.anomalies,
    ).toEqual(["insufficient_rest"]);
  });
});
