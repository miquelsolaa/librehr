import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { LeaveRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// LEA-007: a blackout blocks leave for everyone it covers, so creating or
// removing one is scoped. Org-wide blackouts need org.write; a department
// blackout needs org.write or approve scope plus leading that department.
// A foreign department or blackout id is a 404 identical to an unknown one.
describe("blackout period scope (LEA-007)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let leaveTypeId = "";
  // Led by a.manager; led by a.peer (an employee); no lead; tenant B.
  let deptLed = "";
  let deptPeer = "";
  let deptOther = "";
  let deptB = "";

  const body = (extra: Record<string, unknown> = {}) => ({
    startDate: "2031-03-03",
    endDate: "2031-03-04",
    reason: "Quarter-end closing",
    ...extra,
  });

  const create = (who: FixturePerson | null, payload: unknown) =>
    app.request("/v1/leave/blackouts", {
      method: "POST",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

  const remove = (who: FixturePerson | null, id: string) =>
    app.request(`/v1/leave/blackouts/${id}`, {
      method: "DELETE",
      headers: who ? as(who) : {},
    });

  const countBlackouts = async (orgId: string) => {
    const [row] = await db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM blackout_periods
      WHERE organization_id = ${orgId}
    `;
    return row!.n;
  };

  const seedBlackout = (orgId: string, departmentId?: string) =>
    withTenant(db.sql, { organizationId: orgId }, async (tx) =>
      new LeaveRepository().createBlackoutPeriod(tx, {
        departmentId,
        startDate: "2031-05-05",
        endDate: "2031-05-05",
        reason: "Fixture blackout",
      }),
    ).then((row) => row.id);

  const requestLeave = (who: FixturePerson, date: string) =>
    app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ leaveTypeId, startDate: date, endDate: date }),
    });

  async function seedDepartment(
    orgId: string,
    name: string,
    leadEmployeeId: string | null,
  ) {
    const [row] = await db.sql<{ id: string }[]>`
      INSERT INTO departments (organization_id, name, lead_employee_id)
      VALUES (${orgId}, ${name}, ${leadEmployeeId}) RETURNING id
    `;
    return row!.id;
  }

  /**
   * Foreign and unknown ids must give identical 404s (no oracle). The trace
   * id differs per request, and `instance` echoes the caller's own request
   * path, so both are left out of the comparison.
   */
  async function expectNoOracle(
    run: (id: string) => Response | Promise<Response>,
    foreignId: string,
    code: string,
  ) {
    const foreign = await run(foreignId);
    const unknown = await run(randomUUID());
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    const strip = async (res: Response) => {
      const {
        traceId: _traceId,
        instance: _instance,
        ...rest
      } = (await res.json()) as Record<string, unknown>;
      return JSON.stringify(rest);
    };
    const f = await strip(foreign);
    const u = await strip(unknown);
    expect(f).toBe(u);
    expect(JSON.parse(f)).toMatchObject({ code });
    expect(f).not.toContain(foreignId);
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "blackout-a");
    b = await seedScopedOrg(db.sql, "blackout-b");
    deptLed = await seedDepartment(a.orgId, "Led", a.manager.employeeId);
    deptPeer = await seedDepartment(a.orgId, "Peer led", a.peer.employeeId);
    deptOther = await seedDepartment(a.orgId, "Other", null);
    deptB = await seedDepartment(b.orgId, "Foreign", b.manager.employeeId);

    // a.report has no primary department, so every org-wide blackout of
    // tenant A applies to them and no coverage policy is required.
    await withTenant(db.sql, { organizationId: a.orgId }, async (tx) => {
      const leave = new LeaveRepository();
      leaveTypeId = (
        await leave.createLeaveType(tx, {
          name: "Vacation",
          code: "vacation",
          isPaid: true,
          requiresApproval: true,
        })
      ).id;
      await leave.appendLedgerEntry(tx, {
        employeeId: a.report.employeeId,
        leaveTypeId,
        entryType: "accrual",
        amount: 20,
        effectiveDate: "2031-01-01",
      });
    });

    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
        b.admin,
        b.manager,
      ]),
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /leave/blackouts", () => {
    it("rejects unauthenticated callers", async () => {
      expect((await create(null, body())).status).toBe(401);
    });

    it("rejects an end date before the start date", async () => {
      const res = await create(
        a.admin,
        body({ startDate: "2031-03-04", endDate: "2031-03-03" }),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("lets an admin create org-wide and department blackouts", async () => {
      const orgWide = await create(a.admin, body());
      expect(orgWide.status).toBe(201);
      expect(await orgWide.json()).toMatchObject({ departmentId: null });
      const dept = await create(a.admin, body({ departmentId: deptOther }));
      expect(dept.status).toBe(201);
      expect(await dept.json()).toMatchObject({ departmentId: deptOther });
    });

    it("refuses org-wide blackouts to managers and inserts nothing", async () => {
      const before = await countBlackouts(a.orgId);
      const res = await create(a.manager, body());
      expect(res.status).toBe(403);
      expect(await countBlackouts(a.orgId)).toBe(before);
    });

    it("lets a manager create a blackout only for the department they lead", async () => {
      const led = await create(a.manager, body({ departmentId: deptLed }));
      expect(led.status).toBe(201);
      const other = await create(a.manager, body({ departmentId: deptOther }));
      expect(other.status).toBe(403);
    });

    it("refuses employees and auditors, even a department lead", async () => {
      expect((await create(a.peer, body())).status).toBe(403);
      expect(
        (await create(a.peer, body({ departmentId: deptPeer }))).status,
      ).toBe(403);
      expect((await create(a.auditor, body())).status).toBe(403);
    });

    it("answers a foreign department like an unknown one and inserts nothing", async () => {
      const beforeA = await countBlackouts(a.orgId);
      const beforeB = await countBlackouts(b.orgId);
      await expectNoOracle(
        (id) => create(a.admin, body({ departmentId: id })),
        deptB,
        "DEPARTMENT_NOT_FOUND",
      );
      await expectNoOracle(
        (id) => create(a.manager, body({ departmentId: id })),
        deptB,
        "DEPARTMENT_NOT_FOUND",
      );
      expect(await countBlackouts(a.orgId)).toBe(beforeA);
      expect(await countBlackouts(b.orgId)).toBe(beforeB);
    });

    it("records the department id in the audit entry", async () => {
      const res = await create(a.manager, body({ departmentId: deptLed }));
      const { id } = (await res.json()) as { id: string };
      const [entry] = await db.sql<{ metadata: Record<string, unknown> }[]>`
        SELECT metadata FROM audit_log
        WHERE resource_id = ${id} AND action = 'leave.blackout.create'
      `;
      expect(entry?.metadata).toMatchObject({ departmentId: deptLed });
    });
  });

  describe("DELETE /leave/blackouts/:id", () => {
    it("rejects unauthenticated callers and malformed ids", async () => {
      const id = await seedBlackout(a.orgId);
      expect((await remove(null, id)).status).toBe(401);
      expect((await remove(a.admin, "not-a-uuid")).status).toBe(404);
    });

    it("applies the create policy to removal", async () => {
      const orgWide = await seedBlackout(a.orgId);
      const other = await seedBlackout(a.orgId, deptOther);
      const led = await seedBlackout(a.orgId, deptLed);
      expect((await remove(a.peer, orgWide)).status).toBe(403);
      expect((await remove(a.auditor, orgWide)).status).toBe(403);
      expect((await remove(a.manager, orgWide)).status).toBe(403);
      expect((await remove(a.manager, other)).status).toBe(403);
      expect((await remove(a.manager, led)).status).toBe(200);
      expect((await remove(a.admin, other)).status).toBe(200);
      expect((await remove(a.admin, orgWide)).status).toBe(200);
      // Already removed: 404.
      expect((await remove(a.admin, orgWide)).status).toBe(404);
    });

    it("answers a foreign blackout like an unknown one and keeps it", async () => {
      const foreign = await seedBlackout(b.orgId);
      const before = await countBlackouts(b.orgId);
      await expectNoOracle(
        (id) => remove(a.admin, id),
        foreign,
        "BLACKOUT_NOT_FOUND",
      );
      expect(await countBlackouts(b.orgId)).toBe(before);
    });

    it("audits the removal with ids and dates only", async () => {
      const id = await seedBlackout(a.orgId, deptOther);
      expect((await remove(a.admin, id)).status).toBe(200);
      const [entry] = await db.sql<{ metadata: Record<string, unknown> }[]>`
        SELECT metadata FROM audit_log
        WHERE resource_id = ${id} AND action = 'leave.blackout.delete'
      `;
      expect(entry?.metadata).toEqual({
        departmentId: deptOther,
        startDate: "2031-05-05",
        endDate: "2031-05-05",
      });
    });
  });

  describe("effect on leave requests", () => {
    it("never applies another tenant's blackout", async () => {
      const res = await app.request("/v1/leave/blackouts", {
        method: "POST",
        headers: as(b.admin, true),
        body: JSON.stringify(
          body({ startDate: "2031-06-02", endDate: "2031-06-02" }),
        ),
      });
      expect(res.status).toBe(201);
      expect((await requestLeave(a.report, "2031-06-02")).status).toBe(201);
    });

    it("lets leave through once an org-wide blackout is removed", async () => {
      const res = await create(
        a.admin,
        body({ startDate: "2031-06-09", endDate: "2031-06-09" }),
      );
      const { id } = (await res.json()) as { id: string };
      const blocked = await requestLeave(a.report, "2031-06-09");
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toMatchObject({ code: "BLACKOUT_PERIOD" });
      expect((await remove(a.admin, id)).status).toBe(200);
      expect((await requestLeave(a.report, "2031-06-09")).status).toBe(201);
    });
  });
});
