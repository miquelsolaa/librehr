import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { TimeCorrectionRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// ADM-002 (audit finding 35): the audit log is append-only and hash-chained,
// so time-correction decisions and checklist instantiation log ids and
// coarse fields only, never the typed reason, the title or a name.
describe("time correction and checklist audit entries carry no free text", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  const FREE_TEXT = "Was at the oncology clinic that morning";

  const post = (who: FixturePerson, path: string, body: unknown) =>
    app.request(`/v1${path}`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  const audit = async (action: string, resourceId: string) => {
    const rows = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE organization_id = ${a.orgId}
        AND action = ${action} AND resource_id = ${resourceId}
    `;
    expect(rows).toHaveLength(1);
    return rows[0]?.metadata ?? {};
  };

  const seedCorrection = () =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new TimeCorrectionRepository().create(tx, {
            employeeId: a.report.employeeId,
            proposedEventType: "clock_out",
            proposedOccurredAt: new Date("2026-03-02T17:00:00Z"),
            reason: FREE_TEXT,
          })
        ).id,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "audit-free-text");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("logs a rejected correction without its reason", async () => {
    const id = await seedCorrection();
    const res = await post(a.manager, `/time/corrections/${id}/decide`, {
      decision: "reject",
      reason: FREE_TEXT,
    });
    expect(res.status).toBe(200);
    const metadata = await audit("time.correction.reject", id);
    expect(metadata).toEqual({
      decision: "reject",
      employeeId: a.report.employeeId,
      hasReason: true,
      createdEventId: null,
    });
    expect(JSON.stringify(metadata)).not.toContain("oncology");
  });

  it("logs an approved correction without a reason as such", async () => {
    const id = await seedCorrection();
    const res = await post(a.manager, `/time/corrections/${id}/decide`, {
      decision: "approve",
    });
    expect(res.status).toBe(200);
    expect(await audit("time.correction.approve", id)).toMatchObject({
      hasReason: false,
      createdEventId: expect.any(String),
    });
  });

  it("logs checklist instantiation without the title or the employee's name", async () => {
    const template = await post(a.admin, "/checklists/templates", {
      name: "Welcome",
      type: "offboarding",
      tasks: [
        { title: "Return laptop", assignedRole: "employee", dueOffsetDays: 0 },
      ],
    });
    expect(template.status).toBe(201);
    const templateId = ((await template.json()) as { id: string }).id;

    for (const customTitle of [undefined, `Offboarding - ${FREE_TEXT}`]) {
      const res = await post(a.admin, "/checklists/instances", {
        templateId,
        employeeId: a.report.employeeId,
        baseDate: "2026-12-01",
        ...(customTitle ? { customTitle } : {}),
      });
      expect(res.status).toBe(201);
      const id = ((await res.json()) as { id: string }).id;
      const metadata = await audit("checklist.instantiate", id);
      expect(metadata).toEqual({
        templateId,
        type: "offboarding",
        employeeId: a.report.employeeId,
        baseDate: "2026-12-01",
        customTitle: customTitle !== undefined,
      });
      const text = JSON.stringify(metadata);
      expect(text).not.toContain("oncology");
      expect(text).not.toContain(a.report.name.split(" ")[0] ?? "");
    }
  });
});
