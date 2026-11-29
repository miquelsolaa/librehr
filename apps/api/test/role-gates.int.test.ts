import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// ADM-001: route gates follow ROLE_PERMISSIONS through can()/permissionScope
// instead of role names. For the built-in roles the outcome is unchanged:
// configuration stays with org.write / organization-wide document.write
// (admins), rostering with approvers beyond self, and the auditor (read-only
// on time records) passes none of these gates.
describe("role gates use permissions", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let leaveTypeId = "";

  const send = (
    who: FixturePerson,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    app.request(`/v1${path}`, {
      method,
      headers: as(who, body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const seedLeave = (employeeId: string) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveRequest(tx, {
            employeeId,
            leaveTypeId,
            startDate: "2026-12-14",
            endDate: "2026-12-14",
            workingDays: 1,
          })
        ).id,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "role-gates");
    b = await seedScopedOrg(db.sql, "role-gates-b");
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveType(tx, {
            name: "Vacation",
            code: "VAC",
          })
        ).id,
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
      ]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  const unknownId = randomUUID();
  const adminOnly: [string, string, unknown][] = [
    [
      "POST",
      "/shifts/templates",
      {
        name: "Morning",
        code: "M",
        type: "morning",
        startTime: "06:00",
        endTime: "14:00",
      },
    ],
    [
      "POST",
      "/shifts/patterns",
      {
        name: "Rotation",
        cycleDays: 1,
        steps: [{ stepOrder: 0, isRest: true }],
      },
    ],
    [
      "POST",
      "/custom-fields",
      { name: "Shoe size", code: "shoe_size", fieldType: "text" },
    ],
    ["DELETE", `/custom-fields/${unknownId}`, undefined],
    [
      "POST",
      "/checklists/templates",
      {
        name: "Welcome",
        type: "onboarding",
        tasks: [
          {
            title: "Sign contract",
            assignedRole: "employee",
            dueOffsetDays: 0,
          },
        ],
      },
    ],
    [
      "POST",
      "/documents/templates",
      { name: "Certificate", category: "certificates", content: "Hello" },
    ],
    ["DELETE", `/documents/templates/${unknownId}`, undefined],
    ["POST", "/documents/payslips/bulk", {}],
    ["POST", "/employees/import", { csvContent: "x", dryRun: true }],
  ];

  describe.each(adminOnly)("%s %s", (method, path, body) => {
    it.each(["manager", "report", "auditor"] as const)(
      "forbids the %s",
      async (who) => {
        const res = await send(a[who], method, path, body);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
      },
    );
    it("lets the admin past the gate", async () => {
      const res = await send(a.admin, method, path, body);
      expect(res.status).not.toBe(403);
      expect(res.status).toBeLessThan(500);
    });
  });

  describe("rostering", () => {
    it.each([
      ["POST", "/shifts/assignments", { assignments: [] }],
      [
        "POST",
        "/shifts/generate-roster",
        {
          patternId: unknownId,
          anchorDate: "2026-04-01",
          startDate: "2026-04-01",
          endDate: "2026-04-02",
          employeeIds: [],
        },
      ],
      ["PATCH", `/shifts/swaps/${unknownId}`, { status: "rejected" }],
    ] as const)("forbids the auditor on %s %s", async (method, path, body) => {
      const res = await send(a.auditor, method, path, body);
      expect(res.status).toBe(403);
    });
  });

  describe("GET /v1/leave/requests", () => {
    let reportLeave = "";
    let peerLeave = "";
    beforeAll(async () => {
      reportLeave = await seedLeave(a.report.employeeId);
      peerLeave = await seedLeave(a.peer.employeeId);
    });
    const ids = async (who: FixturePerson) => {
      const res = await send(who, "GET", "/leave/requests");
      expect(res.status).toBe(200);
      return ((await res.json()) as { id: string }[]).map((r) => r.id);
    };

    it("lists the organization for the admin", async () => {
      expect(await ids(a.admin)).toEqual(
        expect.arrayContaining([reportLeave, peerLeave]),
      );
    });
    it("lists a manager's direct reports only", async () => {
      const seen = await ids(a.manager);
      expect(seen).toContain(reportLeave);
      expect(seen).not.toContain(peerLeave);
    });
    it("lists only the employee's own requests", async () => {
      expect(await ids(a.peer)).toEqual([peerLeave]);
    });
    it("shows the auditor no one else's requests", async () => {
      expect(await ids(a.auditor)).toEqual([]);
    });
  });

  describe("POST /v1/leave/requests/:id/cancel", () => {
    const cancel = (who: FixturePerson, id: string) =>
      send(who, "POST", `/leave/requests/${id}/cancel`);

    it("forbids a manager cancelling a report's request", async () => {
      const id = await seedLeave(a.report.employeeId);
      expect((await cancel(a.manager, id)).status).toBe(403);
    });
    it("forbids the auditor", async () => {
      const id = await seedLeave(a.report.employeeId);
      expect((await cancel(a.auditor, id)).status).toBe(403);
    });
    it("lets the employee cancel their own request", async () => {
      const id = await seedLeave(a.report.employeeId);
      expect((await cancel(a.report, id)).status).toBe(200);
    });
    it("lets the admin cancel anyone's request", async () => {
      const id = await seedLeave(a.peer.employeeId);
      expect((await cancel(a.admin, id)).status).toBe(200);
    });
  });

  // TIM-010: the kiosk PIN is a credential, so only the employee or someone
  // who may edit the employee's record (employee.write) sets it.
  describe("PATCH /v1/people/:id/pin", () => {
    const setPin = (who: FixturePerson, employeeId: string) =>
      send(who, "PATCH", `/people/${employeeId}/pin`, { pin: "4821" });

    it("lets the employee set their own PIN", async () => {
      expect((await setPin(a.report, a.report.employeeId)).status).toBe(200);
    });
    it("lets the admin set anyone's PIN", async () => {
      expect((await setPin(a.admin, a.report.employeeId)).status).toBe(200);
    });
    it.each(["manager", "peer", "auditor"] as const)(
      "forbids the %s on someone else's PIN",
      async (who) => {
        const res = await setPin(a[who], a.report.employeeId);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
      },
    );
    it("returns 404 for another tenant's employee", async () => {
      expect((await setPin(a.admin, b.report.employeeId)).status).toBe(404);
    });
  });
});
