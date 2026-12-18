import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// REVIEW.md "list endpoints paginated": GET /documents and GET
// /time/corrections answer one page at a time, never the whole table.
describe("paged lists: documents and time corrections", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const ids = async (who: FixturePerson | null, path: string) => {
    const res = await app.request(path, who ? { headers: as(who) } : {});
    return {
      status: res.status,
      ids:
        res.status === 200
          ? ((await res.json()) as { id: string }[]).map((r) => r.id)
          : [],
    };
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "paging-a");
    b = await seedScopedOrg(db.sql, "paging-b");

    // One statement each, so every row shares created_at, as after a bulk
    // payslip upload: pages must still neither repeat nor skip a row.
    await db.sql`
      WITH d AS (
        INSERT INTO documents (organization_id, employee_id, title, category,
                               audience_type, created_by_id)
        SELECT ${a.orgId}, ${a.report.employeeId}, 'Payslip ' || g, 'payslips',
               'individual', ${a.admin.id}
        FROM generate_series(1, 120) g
        RETURNING id
      )
      INSERT INTO document_versions (organization_id, document_id, version_number,
        storage_key, filename, mime_type, size_bytes, sha256_hash, uploaded_by_id)
      SELECT ${a.orgId}, id, 1, 'fixture/' || id, 'file.pdf', 'application/pdf', 1,
             repeat('0', 64), ${a.admin.id}
      FROM d`;
    // The peer is outside the manager's scope; the report is inside it.
    await db.sql`
      INSERT INTO time_corrections
        (organization_id, employee_id, proposed_event_type, proposed_occurred_at, reason)
      SELECT ${a.orgId}, e, 'clock_in', '2030-01-02T08:00:00Z', 'Fixture'
      FROM (
        SELECT ${a.peer.employeeId}::uuid AS e FROM generate_series(1, 105)
        UNION ALL
        SELECT ${a.report.employeeId}::uuid FROM generate_series(1, 3)
      ) rows`;

    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, b.admin]),
    });
  });
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("GET /v1/documents", () => {
    it("returns at most 100 by default and pages without repeats", async () => {
      expect((await ids(a.admin, "/v1/documents")).ids).toHaveLength(100);
      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          ids(a.admin, `/v1/documents?page=${page}&pageSize=50`),
        ),
      );
      expect(pages.map((p) => p.ids.length)).toEqual([50, 50, 20]);
      expect(new Set(pages.flatMap((p) => p.ids)).size).toBe(120);
      expect(
        (await ids(a.admin, "/v1/documents?page=4&pageSize=50")).ids,
      ).toEqual([]);
    });

    it("pages the employee's own folder too", async () => {
      const first = await ids(a.report, "/v1/documents?pageSize=70");
      const second = await ids(a.report, "/v1/documents?page=2&pageSize=70");
      expect([first.ids.length, second.ids.length]).toEqual([70, 50]);
    });

    it("refuses a page size over the maximum or a page below 1", async () => {
      for (const query of ["pageSize=101", "pageSize=0", "page=0"]) {
        expect((await ids(a.admin, `/v1/documents?${query}`)).status).toBe(400);
      }
    });

    it("needs a session and never lists another tenant's documents", async () => {
      expect((await ids(null, "/v1/documents")).status).toBe(401);
      const foreign = await ids(b.admin, "/v1/documents?pageSize=100");
      expect(foreign).toEqual({ status: 200, ids: [] });
    });
  });

  describe("GET /v1/time/corrections", () => {
    it("pages the organization's corrections without repeats", async () => {
      expect((await ids(a.admin, "/v1/time/corrections")).ids).toHaveLength(
        100,
      );
      const second = await ids(a.admin, "/v1/time/corrections?page=2");
      expect(second.ids).toHaveLength(8);
      const first = await ids(a.admin, "/v1/time/corrections?page=1");
      expect(new Set([...first.ids, ...second.ids]).size).toBe(108);
    });

    it("applies the manager's scope before paging", async () => {
      // The 105 newer-or-equal peer rows must not fill the manager's page.
      const res = await ids(a.manager, "/v1/time/corrections?pageSize=10");
      expect(res.ids).toHaveLength(3);
    });

    it("refuses a bad page, no session, a foreign employee and other tenants", async () => {
      expect(
        (await ids(a.admin, "/v1/time/corrections?pageSize=500")).status,
      ).toBe(400);
      expect((await ids(null, "/v1/time/corrections")).status).toBe(401);
      expect(
        (
          await ids(
            a.manager,
            `/v1/time/corrections?employeeId=${a.peer.employeeId}`,
          )
        ).status,
      ).toBe(403);
      expect(await ids(b.admin, "/v1/time/corrections")).toEqual({
        status: 200,
        ids: [],
      });
    });
  });
});
