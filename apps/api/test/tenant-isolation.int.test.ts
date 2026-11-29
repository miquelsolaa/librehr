import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { OrganizationResponse } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { expectNoLeak, tenantMarkers } from "./support/authz-matrix.js";

// PRD security NFR: RLS tenant isolation verified by tests. The app runs on
// the RLS-bound librehr_app pool against a real Postgres, so the organization
// it returns comes from the request's tenant context, not from a fake SQL
// double that only echoes back the parameter it was given.
describe("API cross-tenant isolation (GET /v1/org)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "iso-a");
    b = await seedScopedOrg(db.sql, "iso-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.report, b.admin]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    expect((await app.request("/v1/org")).status).toBe(401);
  });

  it("returns each tenant its own organization and nothing of the other", async () => {
    const cases = [
      { who: a.admin, own: a, other: b, name: "Fixture iso-a" },
      { who: a.report, own: a, other: b, name: "Fixture iso-a" },
      { who: b.admin, own: b, other: a, name: "Fixture iso-b" },
    ];
    for (const { who, own, other, name } of cases) {
      const res = await app.request("/v1/org", { headers: as(who) });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      const body = JSON.parse(text) as OrganizationResponse;
      expect(body.id).toBe(own.orgId);
      expect(body.name).toBe(name);
      expectNoLeak(text, tenantMarkers(other));
    }
  });
});
