import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import type { ProblemDetails } from "@librehr/contracts";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// PRIV-8 (D-17): a leave request note is capped at 500 characters.
describe("leave request notes are capped at 500 characters", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId: string;
  const leave = new LeaveRepository();

  const submit = (who: FixturePerson, date: string, notes: string) =>
    app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({
        leaveTypeId,
        startDate: date,
        endDate: date,
        notes,
      }),
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-notes-length");
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (await leave.createLeaveType(tx, { name: "Vacation", code: "vac" })).id,
    );
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report]),
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("refuses a 501-character note with 400 and a validation error", async () => {
    const res = await submit(a.report, "2027-09-01", "a".repeat(501));
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    const body = (await res.json()) as ProblemDetails;
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.errors?.some((e) => e.field === "notes")).toBe(true);
  });

  it("accepts a 500-character note", async () => {
    const res = await submit(a.report, "2027-09-02", "a".repeat(500));
    expect(res.status, await res.clone().text()).toBe(201);
  });

  it("accepts a request with no note", async () => {
    const res = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(a.report, true),
      body: JSON.stringify({
        leaveTypeId,
        startDate: "2027-09-03",
        endDate: "2027-09-03",
      }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
  });
});
