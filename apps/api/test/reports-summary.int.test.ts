import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { withTenant, type TenantTx } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import type { AuthUser, ReportsSummaryResponse } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import type { AuthPort } from "../src/ports/auth.js";

// RPT-001 HR summary on the RLS-bound pool: figures come only from the
// caller's tenant; absences use coarse categories and suppress small groups.
const orgA = "81000000-0000-0000-0000-000000000001";
const orgB = "81000000-0000-0000-0000-000000000002";
const users: Record<string, AuthUser> = {
  adminA: {
    id: "81000000-0000-0000-0000-0000000000a1",
    email: "admin-a@example.invalid",
    name: "Admin A",
    role: "admin",
    organizationId: orgA,
  },
  employeeA: {
    id: "81000000-0000-0000-0000-0000000000a2",
    email: "employee-a@example.invalid",
    name: "Employee A",
    role: "employee",
    organizationId: orgA,
  },
  managerA: {
    id: "81000000-0000-0000-0000-0000000000a3",
    email: "manager-a@example.invalid",
    name: "Manager A",
    role: "manager",
    organizationId: orgA,
  },
  adminB: {
    id: "81000000-0000-0000-0000-0000000000b1",
    email: "admin-b@example.invalid",
    name: "Admin B",
    role: "admin",
    organizationId: orgB,
  },
};
const auth: AuthPort = {
  async verifyCredentials() {
    return null;
  },
  async createSession(user: AuthUser) {
    return { user, token: user.id, expiresAt: new Date(Date.now() + 60000) };
  },
  async getSession(token) {
    const user = users[token];
    return user
      ? { user, token, expiresAt: new Date(Date.now() + 60000) }
      : null;
  },
  async revokeSession() {},
};
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function insertOne(query: Promise<{ id: string }[]>) {
  const rows = await query;
  return rows[0]!.id;
}

async function seedTenant(
  tx: TenantTx,
  departments: Record<string, number>,
): Promise<string[]> {
  const location = await insertOne(
    tx`INSERT INTO locations (name, city) VALUES ('HQ', 'Girona') RETURNING id`,
  );
  const calendar = await insertOne(
    tx`INSERT INTO holiday_calendars (location_id, year) VALUES (${location}, 2026) RETURNING id`,
  );
  await tx`INSERT INTO holidays (calendar_id, date, name) VALUES (${calendar}, '2026-03-19', 'Local holiday')`;
  const schedule = await insertOne(
    tx`INSERT INTO schedules (name, type, weekly_hours, is_default) VALUES ('Default', 'fixed', 40, true) RETURNING id`,
  );
  for (let day = 1; day <= 7; day++)
    await tx`INSERT INTO schedule_rules (schedule_id, day_of_week, expected_hours) VALUES (${schedule}, ${day}, ${day <= 5 ? 8 : 0})`;
  const ids: string[] = [];
  for (const [name, size] of Object.entries(departments)) {
    const department = await insertOne(
      tx`INSERT INTO departments (name) VALUES (${name}) RETURNING id`,
    );
    for (let i = 0; i < size; i++) {
      const employee =
        await insertOne(tx`INSERT INTO employees (first_name, last_name, email, department_id, location_id)
           VALUES ('Test', ${`${name}-${i}`}, ${`${name}-${i}@example.invalid`}, ${department}, ${location})
           RETURNING id`);
      await tx`INSERT INTO employments (employee_id, job_title, start_date) VALUES (${employee}, 'Staff', '2025-01-01')`;
      ids.push(employee);
    }
  }
  return ids;
}

async function leaveType(tx: TenantTx, code: string) {
  return insertOne(
    tx`INSERT INTO leave_types (name, code) VALUES (${code}, ${code}) RETURNING id`,
  );
}

describe("GET /v1/reports/summary (RPT-001)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for report tests");
    db = database;
    await runMigrations(db.connectionString);
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES (${orgA}, 'Summary A', 'summary-a'), (${orgB}, 'Summary B', 'summary-b')`;
    await withTenant(db.sql, { organizationId: orgA }, async (tx) => {
      // Ops: e1, e2 and e3 (leaves on 13 March); Legal: e4; Sales: e5, e6.
      const [e1, e2, e3, , e5] = await seedTenant(tx, {
        Ops: 3,
        Legal: 1,
        Sales: 2,
      });
      await tx`UPDATE employees SET status = 'terminated', termination_date = '2026-03-13', termination_reason = 'voluntary_resignation' WHERE id = ${e3!}`;
      await tx`UPDATE employments SET end_date = '2026-03-13' WHERE employee_id = ${e3!}`;
      const vacation = await leaveType(tx, "vacation");
      const sick = await leaveType(tx, "sick_leave");
      await tx`INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, half_day_start, working_days, status, notes)
               VALUES (${e1!}, ${vacation}, '2026-03-30', '2026-04-02', false, 4, 'approved', NULL),
                      (${e2!}, ${sick}, '2026-03-04', '2026-03-04', true, 0.5, 'approved', 'private note'),
                      (${e5!}, ${vacation}, '2026-03-09', '2026-03-13', false, 5, 'pending', NULL)`;
      // e1 works 10 h on Mon 2 March; e2 works 4 h on the 19 March holiday.
      await tx`INSERT INTO time_events (employee_id, event_type, occurred_at, recorded_at, source, actor_id, hash, seq)
               VALUES (${e1!}, 'clock_in', '2026-03-02T08:00:00Z', '2026-03-02T08:00:00Z', 'web', ${users["adminA"]!.id}, 'sum-a-1', 1),
                      (${e1!}, 'clock_out', '2026-03-02T18:00:00Z', '2026-03-02T18:00:00Z', 'web', ${users["adminA"]!.id}, 'sum-a-2', 2),
                      (${e2!}, 'clock_in', '2026-03-19T08:00:00Z', '2026-03-19T08:00:00Z', 'web', ${users["adminA"]!.id}, 'sum-a-3', 1),
                      (${e2!}, 'clock_out', '2026-03-19T12:00:00Z', '2026-03-19T12:00:00Z', 'web', ${users["adminA"]!.id}, 'sum-a-4', 2)`;
    });
    await withTenant(db.sql, { organizationId: orgB }, async (tx) => {
      const [b1] = await seedTenant(tx, { Secret: 1 });
      const sick = await leaveType(tx, "sick_leave");
      await tx`INSERT INTO leave_requests (employee_id, leave_type_id, start_date, end_date, working_days, status)
               VALUES (${b1!}, ${sick}, '2026-03-02', '2026-03-13', 10, 'approved')`;
    });
    app = createApp({
      sql: await db.appSql(),
      authPort: auth,
      reportMinGroupSize: 2,
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  const summary = async (token: string | null, query: string) =>
    app.request(`/v1/reports/summary?${query}`, {
      headers: token ? bearer(token) : {},
    });
  const march = "startDate=2026-03-01&endDate=2026-03-31";

  it("returns 401 without a session", async () => {
    expect((await summary(null, march)).status).toBe(401);
  });

  it("returns 403 to non-administrators", async () => {
    for (const token of ["employeeA", "managerA"]) {
      const res = await summary(token, march);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("returns 400 for missing, impossible or unordered dates", async () => {
    for (const query of [
      "",
      "startDate=2026-02-30&endDate=2026-03-01",
      "startDate=2026-03-31&endDate=2026-03-01",
    ]) {
      const res = await summary("adminA", query);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("rejects oversized periods", async () => {
    const res = await summary(
      "adminA",
      "startDate=2000-01-01&endDate=2100-12-31",
    );
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "REPORT_TOO_LARGE" });
  });

  it("summarizes turnover, absences and suppression for March", async () => {
    const res = await summary("adminA", march);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ReportsSummaryResponse;
    expect(body.turnover).toMatchObject({
      startingHeadcount: 6,
      endingHeadcount: 5,
      leaversCount: 1,
      leaversByGroup: { voluntary: 1 },
      turnoverRatePercent: 18.18,
    });
    // 22 weekdays minus the holiday: 21 days each, 10 for the leaver.
    expect(body.absences).toMatchObject({
      employees: 6,
      plannedDays: 115,
      absentDays: 2.5,
      absenceRatePercent: 2.17,
      byCategory: { vacation: 2, sick: 0.5, unpaid: 0 },
    });
    const rows = Object.fromEntries(
      body.absences.byDepartment.map((row) => [row.departmentName, row]),
    );
    expect(rows["Ops"]).toMatchObject({
      employees: 3,
      suppressed: false,
      plannedDays: 52,
      absentDays: 2.5,
    });
    // Legal (1) is below 2; Sales is suppressed too so Legal is not derivable.
    expect(rows["Legal"]).toMatchObject({ suppressed: true, absentDays: null });
    expect(rows["Sales"]).toMatchObject({
      suppressed: true,
      plannedDays: null,
    });
    expect(body.minGroupSize).toBe(2);
    expect(JSON.stringify(body)).not.toContain("private note");
  });

  it("balances overtime per employee against the schedule", async () => {
    const res = await summary(
      "adminA",
      "startDate=2026-03-02&endDate=2026-03-02",
    );
    const body = (await res.json()) as ReportsSummaryResponse;
    expect(body.overtime).toMatchObject({
      employees: 6,
      employeesWithoutSchedule: 0,
      employeesWithOvertime: 1,
      workedMinutes: 600,
      expectedMinutes: 6 * 480,
      overtimeMinutes: 120,
      undertimeMinutes: 5 * 480,
    });
  });

  it("owes no hours on a location holiday, so holiday work is overtime", async () => {
    const res = await summary(
      "adminA",
      "startDate=2026-03-19&endDate=2026-03-19",
    );
    const body = (await res.json()) as ReportsSummaryResponse;
    expect(body.overtime).toMatchObject({
      expectedMinutes: 0,
      workedMinutes: 240,
      overtimeMinutes: 240,
      employeesWithOvertime: 1,
    });
    expect(body.absences.plannedDays).toBe(0);
  });

  it("never mixes tenants: each admin sees only their organization", async () => {
    const a = (await (
      await summary("adminA", march)
    ).json()) as ReportsSummaryResponse;
    expect(
      a.absences.byDepartment.map((row) => row.departmentName),
    ).not.toContain("Secret");
    const res = await summary("adminB", march);
    expect(res.status).toBe(200);
    const b = (await res.json()) as ReportsSummaryResponse;
    expect(b.absences).toMatchObject({
      employees: 1,
      absentDays: 10,
      // One person is below the threshold: no category split.
      byCategory: null,
    });
    expect(b.absences.byDepartment).toEqual([
      expect.objectContaining({ departmentName: "Secret", suppressed: true }),
    ]);
  });
});
