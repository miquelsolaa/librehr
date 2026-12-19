import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import type { LeaveRequest, ProblemDetails } from "@librehr/contracts";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { collectNoticeEmails } from "./support/drain-notice-outbox.js";

// Finding 17 (LEA-001): the leave type flags countsWorkingDays,
// halfDaysAllowed and requiresApproval are applied at submission.
// Finding 21 (LEA-003): holidays are never charged because a year's calendar
// is missing or the employee has no location.
describe("leave type rules and holiday fallback at submission", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const leave = new LeaveRepository();
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };
  const types: Record<string, string> = {};

  async function seedType(
    orgId: string,
    code: string,
    flags: {
      countsWorkingDays?: boolean;
      halfDaysAllowed?: boolean;
      requiresApproval?: boolean;
    } = {},
  ): Promise<string> {
    return withTenant(
      db.sql,
      { organizationId: orgId },
      async (tx) =>
        (await leave.createLeaveType(tx, { name: code, code, ...flags })).id,
    );
  }

  const submit = async (
    who: FixturePerson,
    body: Record<string, unknown>,
  ): Promise<Response> => {
    const res = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return res;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-type-rules-a");
    b = await seedScopedOrg(db.sql, "leave-type-rules-b");
    types["calendar"] = await seedType(a.orgId, "MARRIAGE", {
      countsWorkingDays: false,
    });
    types["wholeDays"] = await seedType(a.orgId, "WHOLE", {
      halfDaysAllowed: false,
    });
    types["auto"] = await seedType(a.orgId, "AUTO", {
      requiresApproval: false,
    });
    types["vacation"] = await seedType(a.orgId, "VAC");
    types["foreign"] = await seedType(b.orgId, "VAC");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
        b.admin,
      ]),
      mailPort,
      config: { appUrl: "https://hr.example.invalid" },
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("charges calendar days on a type that does not count working days", async () => {
    // 15 calendar days of marriage leave, Monday to Monday: 11 working days.
    const res = await submit(a.report, {
      leaveTypeId: types["calendar"],
      startDate: "2031-06-02",
      endDate: "2031-06-16",
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as LeaveRequest).workingDays).toBe(15);
  });

  it("refuses half days on a type that only allows whole days", async () => {
    const res = await submit(a.report, {
      leaveTypeId: types["wholeDays"],
      startDate: "2031-07-01",
      endDate: "2031-07-02",
      halfDayEnd: true,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "HALF_DAYS_NOT_ALLOWED",
    );
    const whole = await submit(a.report, {
      leaveTypeId: types["wholeDays"],
      startDate: "2031-07-01",
      endDate: "2031-07-02",
    });
    expect(whole.status).toBe(201);
  });

  it("approves a request at once when its type requires no approval", async () => {
    sent.length = 0;
    const res = await submit(a.report, {
      leaveTypeId: types["auto"],
      startDate: "2031-09-01",
      endDate: "2031-09-02",
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as LeaveRequest;
    expect(created.status).toBe("approved");
    expect(created.approverId).toBeNull();

    // The usage is in the ledger, like any approval.
    const usage = await db.sql<{ amount: string; effectiveDate: string }[]>`
      SELECT amount::text, effective_date::text AS "effectiveDate"
      FROM leave_ledger
      WHERE source_ref = ${created.id} AND entry_type = 'usage'
    `;
    expect(usage).toEqual([{ amount: "-2.00", effectiveDate: "2031-09-01" }]);

    // Nobody is asked to decide it: no approval email, not in the inbox.
    expect(sent).toEqual([]);
    const inbox = await app.request("/v1/approvals/pending", {
      headers: as(a.manager),
    });
    expect(inbox.status).toBe(200);
    expect(JSON.stringify(await inbox.json())).not.toContain(created.id);

    // One transaction: both rows share created_at, so order by action.
    const audit = await db.sql<{ action: string; automatic: string | null }[]>`
      SELECT action, metadata->>'automatic' AS automatic FROM audit_log
      WHERE resource_id = ${created.id} ORDER BY action DESC
    `;
    expect(audit).toEqual([
      { action: "leave.request.create", automatic: null },
      { action: "leave.request.approve", automatic: "true" },
    ]);
  });

  it("tells the employee when HR submits a request that needs no approval", async () => {
    sent.length = 0;
    const res = await submit(a.admin, {
      leaveTypeId: types["auto"],
      employeeId: a.peer.employeeId,
      startDate: "2031-09-08",
      endDate: "2031-09-08",
    });
    expect(res.status).toBe(201);
    expect(sent.map((m) => m.to)).toEqual([a.peer.email]);
  });

  it("does not charge national holidays to an employee without a location", async () => {
    // 21 Dec 2026 to 8 Jan 2027: 15 weekdays, of which 25 Dec, 1 Jan and
    // 6 Jan are national holidays. No calendar was ever seeded.
    const res = await submit(a.peer, {
      leaveTypeId: types["vacation"],
      startDate: "2026-12-21",
      endDate: "2027-01-08",
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as LeaveRequest).workingDays).toBe(12);
  });

  it("uses the location's calendar when the year has one, even an empty one", async () => {
    const loc = await db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, city, region)
      VALUES (${a.orgId}, 'Girona', 'Girona', 'CT') RETURNING id
    `;
    await db.sql`UPDATE employees SET location_id = ${loc[0]!.id} WHERE id = ${a.manager.employeeId}`;
    await db.sql`
      INSERT INTO holiday_calendars (organization_id, location_id, year)
      VALUES (${a.orgId}, ${loc[0]!.id}, 2032)
    `;
    // 2032 has an (empty) calendar: 1 Jan 2032 (Thursday) is charged.
    const kept = await submit(a.manager, {
      leaveTypeId: types["vacation"],
      startDate: "2032-01-01",
      endDate: "2032-01-02",
    });
    expect(kept.status).toBe(201);
    expect(((await kept.json()) as LeaveRequest).workingDays).toBe(2);
    // 2033 has none: the statutory calendar applies, 6 Jan 2033 is free.
    const fallback = await submit(a.manager, {
      leaveTypeId: types["vacation"],
      startDate: "2033-01-05",
      endDate: "2033-01-07",
    });
    expect(fallback.status).toBe(201);
    expect(((await fallback.json()) as LeaveRequest).workingDays).toBe(2);
  });

  it("refuses a year with no calendar outside a country with a statutory one", async () => {
    const loc = await db.sql<{ id: string }[]>`
      INSERT INTO locations (organization_id, name, city, region, country)
      VALUES (${a.orgId}, 'Lisboa', 'Lisboa', 'LX', 'PT') RETURNING id
    `;
    await db.sql`UPDATE employees SET location_id = ${loc[0]!.id} WHERE id = ${a.report.employeeId}`;
    const res = await submit(a.report, {
      leaveTypeId: types["vacation"],
      startDate: "2034-03-06",
      endDate: "2034-03-07",
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "HOLIDAY_CALENDAR_MISSING",
    );
    await db.sql`UPDATE employees SET location_id = NULL WHERE id = ${a.report.employeeId}`;
    // Without a location in an organization with a location abroad, no
    // statutory calendar can stand in either.
    const unplaced = await submit(a.report, {
      leaveTypeId: types["vacation"],
      startDate: "2034-03-06",
      endDate: "2034-03-07",
    });
    expect(unplaced.status).toBe(409);
    // A calendar-day type charges holidays anyway: it needs no calendar.
    const calendarDays = await submit(a.report, {
      leaveTypeId: types["calendar"],
      startDate: "2034-03-06",
      endDate: "2034-03-07",
    });
    expect(calendarDays.status).toBe(201);
  });

  it("rejects bad input, anonymous callers and another tenant's leave type", async () => {
    const invalid = await submit(a.report, { leaveTypeId: "nope" });
    expect(invalid.status).toBe(400);
    const anonymous = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        leaveTypeId: types["auto"],
        startDate: "2031-10-01",
        endDate: "2031-10-01",
      }),
    });
    expect(anonymous.status).toBe(401);
    const forbidden = await submit(a.report, {
      leaveTypeId: types["auto"],
      employeeId: a.peer.employeeId,
      startDate: "2031-10-01",
      endDate: "2031-10-01",
    });
    expect(forbidden.status).toBe(403);
    const foreign = await submit(a.report, {
      leaveTypeId: types["foreign"],
      startDate: "2031-10-01",
      endDate: "2031-10-01",
    });
    expect(foreign.status).toBe(404);
  });
});
