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

describe("Phase 1 API Integration Tests (ORG-004, ORG-005, EMP-002, EMP-005)", () => {
  let db: TestDatabase;
  let org: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for route integration tests");
    db = database;
    await runMigrations(db.connectionString);
    org = await seedScopedOrg(db.sql, "org-self-service");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([org.admin, org.report]),
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it("returns 401 when requesting org chart without authentication", async () => {
    const res = await app.request("/v1/people/org-chart", {
      method: "GET",
    });

    expect(res.status).toBe(401);
  });

  it("prevents non-admin staff from creating custom field definitions", async () => {
    const res = await app.request("/v1/custom-fields", {
      method: "POST",
      headers: as(org.report, true),
      body: JSON.stringify({
        name: "Shoe Size",
        code: "shoe_size",
        fieldType: "text",
      }),
    });

    expect(res.status).toBe(403);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("FORBIDDEN");
  });

  it("validates custom field definition payload", async () => {
    const res = await app.request("/v1/custom-fields", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        // missing name and code
        fieldType: "invalid_type",
      }),
    });

    expect(res.status).toBe(400);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_FAILED");
  });

  it("validates emergency contact creation payload", async () => {
    const res = await app.request(
      `/v1/people/${org.report.employeeId}/emergency-contacts`,
      {
        method: "POST",
        headers: as(org.admin, true),
        body: JSON.stringify({
          // missing fullName, relationship, phonePrimary
        }),
      },
    );

    expect(res.status).toBe(400);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_FAILED");
  });

  it("requires authentication for employee self-service update", async () => {
    const res = await app.request(
      "/v1/people/33333333-3333-3333-3333-333333333333/self-service",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          phone: "+34 600 000 000",
        }),
      },
    );

    expect(res.status).toBe(401);
  });
});
