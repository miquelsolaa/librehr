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

// ADM-002: the audit log is append-only and cannot be corrected or erased,
// so its details carry ids and categories only. Free text typed by a person
// (it may name people or a health reason) stays on the record it belongs to.
describe("leave audit entries carry no free text", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";
  const FREE_TEXT = "Marta is recovering from knee surgery";

  const post = (who: FixturePerson, path: string, body: unknown) =>
    app.request(`/v1${path}`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  const audit = async (action: string, resourceId: string) => {
    const rows = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE action = ${action} AND resource_id = ${resourceId}
    `;
    expect(rows).toHaveLength(1);
    return rows[0]?.metadata ?? {};
  };

  const seedRequest = (day: string) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveRequest(tx, {
            employeeId: a.report.employeeId,
            leaveTypeId,
            startDate: day,
            endDate: day,
            workingDays: 1,
          })
        ).id,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-audit-text");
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
      authPort: fixtureAuthPort([a.admin, a.manager]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("keeps a balance adjustment's note on the ledger entry only", async () => {
    const res = await post(a.admin, "/leave/adjust", {
      employeeId: a.report.employeeId,
      leaveTypeId,
      amount: 2,
      note: FREE_TEXT,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const entry = (await res.json()) as { id: string; note: string };
    expect(entry.note).toBe(FREE_TEXT);

    const metadata = await audit("leave.balance.adjust", entry.id);
    expect(JSON.stringify(metadata)).not.toContain(FREE_TEXT);
    expect(metadata).toEqual({
      employeeId: a.report.employeeId,
      leaveTypeId,
      amount: 2,
    });
  });

  it("keeps a blackout's reason on the blackout only", async () => {
    const res = await post(a.admin, "/leave/blackouts", {
      startDate: "2031-08-01",
      endDate: "2031-08-15",
      reason: FREE_TEXT,
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const blackout = (await res.json()) as { id: string; reason: string };
    expect(blackout.reason).toBe(FREE_TEXT);

    const metadata = await audit("leave.blackout.create", blackout.id);
    expect(JSON.stringify(metadata)).not.toContain(FREE_TEXT);
    expect(metadata).toMatchObject({
      startDate: "2031-08-01",
      endDate: "2031-08-15",
    });
  });

  it.each(["approve", "reject"] as const)(
    "keeps the reason of a %s decision on the request only",
    async (decision) => {
      const id = await seedRequest(
        decision === "approve" ? "2031-09-01" : "2031-09-02",
      );
      const res = await post(a.manager, `/leave/requests/${id}/decide`, {
        decision,
        reason: FREE_TEXT,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(
        ((await res.json()) as { decisionReason: string }).decisionReason,
      ).toBe(FREE_TEXT);

      const metadata = await audit(`leave.request.${decision}`, id);
      expect(JSON.stringify(metadata)).not.toContain(FREE_TEXT);
      expect(metadata).toEqual({
        decision,
        employeeId: a.report.employeeId,
        hasReason: true,
      });
    },
  );
});
