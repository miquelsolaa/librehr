import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { AuditRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// ADM-002: the audit log is readable by admins and auditors of the
// organization only.
describe("GET /v1/audit", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let otherTenantEntry = "";

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "audit-a");
    b = await seedScopedOrg(db.sql, "audit-b");
    const log = (fixture: ScopedOrgFixture, resourceId: string) =>
      withTenant(
        db.sql,
        { organizationId: fixture.orgId, userId: fixture.admin.id },
        (tx) =>
          new AuditRepository().log(tx, {
            actorId: fixture.admin.id,
            action: "fixture.event",
            resourceType: "employee",
            resourceId,
          }),
      );
    await log(a, a.report.employeeId);
    await log(b, b.report.employeeId);
    otherTenantEntry = b.report.employeeId;
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.auditor, a.manager, a.report]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    expect((await app.request("/v1/audit")).status).toBe(401);
  });

  it("lets admins and auditors read their organization's log", async () => {
    for (const who of [a.admin, a.auditor]) {
      const res = await app.request("/v1/audit?limit=100", {
        headers: as(who),
      });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain(a.report.employeeId);
      expect(text).not.toContain(otherTenantEntry);
    }
  });

  it("forbids managers and employees", async () => {
    for (const who of [a.manager, a.report]) {
      expect(
        (await app.request("/v1/audit", { headers: as(who) })).status,
      ).toBe(403);
    }
  });

  it("rejects invalid filters", async () => {
    for (const query of [
      "limit=abc",
      "cursor=not-a-cursor",
      "cursor=%25%25",
      "from=2026-02-30",
      "from=2026-03-02&to=2026-03-01",
    ]) {
      const res = await app.request(`/v1/audit?${query}`, {
        headers: as(a.admin),
      });
      expect(res.status, query).toBe(400);
    }
  });

  describe("paging and date range", () => {
    type Row = { id: string; createdAt: string; cursor: string };
    const list = async (query: string): Promise<Row[]> => {
      const res = await app.request(`/v1/audit?resourceType=page${query}`, {
        headers: as(a.auditor),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as Row[];
    };

    beforeAll(async () => {
      // 250 entries, two per microsecond-distinct instant pair sharing one
      // created_at, so the id tie-break is exercised too. Days are 2025-03-01
      // to 2025-03-05 (50 a day), at noon UTC.
      await withTenant(
        db.sql,
        { organizationId: a.orgId },
        (tx) => tx`
        INSERT INTO audit_log (organization_id, actor_id, action, resource_type, resource_id, created_at)
        SELECT ${a.orgId}, ${a.admin.id}, 'fixture.page', 'page', n::text,
               '2025-03-01T12:00:00Z'::timestamptz
                 + ((n / 50) || ' days')::interval
                 + ((n / 2) || ' microseconds')::interval
        FROM generate_series(0, 249) AS n`,
      );
      await withTenant(
        db.sql,
        { organizationId: b.orgId },
        (tx) => tx`
        INSERT INTO audit_log (organization_id, actor_id, action, resource_type, resource_id, created_at)
        VALUES (${b.orgId}, ${b.admin.id}, 'fixture.page', 'page', 'other-tenant', '2025-03-02T12:00:00Z')`,
      );
    });

    it("reaches every entry past the first 100 by following the cursor", async () => {
      const seen: Row[] = [];
      let cursor = "";
      for (let pages = 0; pages < 10; pages++) {
        const page = await list(`&limit=100${cursor}`);
        seen.push(...page);
        if (page.length < 100) break;
        cursor = `&cursor=${page.at(-1)!.cursor}`;
      }
      expect(seen).toHaveLength(250);
      expect(new Set(seen.map((row) => row.id)).size).toBe(250);
      const times = seen.map((row) => row.createdAt);
      expect(times).toEqual([...times].sort().reverse());
    });

    it("filters by calendar day in the organization's time zone", async () => {
      expect(
        await list("&limit=100&from=2025-03-02&to=2025-03-02"),
      ).toHaveLength(50);
      const firstTwoDays = await list("&limit=100&to=2025-03-02");
      expect(firstTwoDays).toHaveLength(100);
      const fromDayFour = await list("&limit=100&from=2025-03-04");
      expect(fromDayFour).toHaveLength(100);
      expect(await list("&from=2030-01-01")).toHaveLength(0);
    });

    it("never lists another organization's entries", async () => {
      const res = await app.request("/v1/audit?resourceType=page&limit=100", {
        headers: as(a.admin),
      });
      expect(await res.text()).not.toContain("other-tenant");
    });
  });
});
