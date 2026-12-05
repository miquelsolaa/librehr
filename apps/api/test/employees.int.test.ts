import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import type { ProblemDetails } from "@librehr/contracts";

describe("Employees API Integration Tests (EMP-001 - EMP-007, ADM-001, ADM-002)", () => {
  let db: TestDatabase;
  let org: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for route integration tests");
    db = database;
    await runMigrations(db.connectionString);
    org = await seedScopedOrg(db.sql, "employees");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([org.admin, org.report]),
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it("validates a Spanish DNI/NIE on employee creation", async () => {
    const res = await app.request("/v1/employees", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        firstName: "Carles",
        lastName: "Puig",
        email: "carles@librehr.test",
        departmentId: "00000000-0000-0000-0000-0000000000d1",
        nationalId: "00000000A", // Invalid control letter
      }),
    });

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "INVALID_NATIONAL_ID" });
  });

  it("rejects unauthorized access when employee role attempts admin operations", async () => {
    const res = await app.request("/v1/employees", {
      method: "POST",
      headers: as(org.report, true),
      body: JSON.stringify({
        firstName: "Test",
        lastName: "User",
        email: "test@librehr.test",
      }),
    });

    expect(res.status).toBe(403);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("FORBIDDEN");
  });
});
