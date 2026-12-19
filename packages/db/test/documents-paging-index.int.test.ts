import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  appRoleConnectionString,
  getTestDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import type { DocumentVisibility } from "../src/repositories/document-types.js";
import { DocumentRepository } from "../src/repositories/document.repository.js";
import { withTenant } from "../src/with-tenant.js";

interface Captured {
  query: string;
  parameters: unknown[];
}

// DOC-001: GET /documents pages live documents of one organization, newest
// first (created_at DESC, id DESC). Migration 0087 indexes exactly that, so
// a page is read in index order instead of sorting every live document.
describe("documents paging index (0087)", () => {
  let db: TestDatabase;
  let app: Sql;
  const captured: Captured[] = [];
  const orgA = randomUUID();
  const orgB = randomUUID();
  const repo = new DocumentRepository();

  const seedDocuments = async (org: string, count: number) => {
    await db.sql`
      WITH d AS (
        INSERT INTO documents (organization_id, title, category, audience_type,
                               created_by_id, created_at, deleted_at)
        SELECT ${org}, 'Fixture ' || n, 'other', 'company', ${randomUUID()},
               now() - n * interval '1 minute',
               CASE WHEN n % 10 = 0 THEN now() END
        FROM generate_series(1, ${count}) AS n
        RETURNING id, organization_id)
      INSERT INTO document_versions (organization_id, document_id, storage_key,
        filename, mime_type, size_bytes, sha256_hash, uploaded_by_id)
      SELECT organization_id, id, 'fixture/' || id, 'f.pdf', 'application/pdf',
             1, ${"0".repeat(64)}, ${randomUUID()}
      FROM d`;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    await db.appSql(); // creates the runtime login role
    const [{ name } = { name: "" }] = await db.sql<{ name: string }[]>`
      SELECT current_database() AS name`;
    // The runtime role, with every statement it sends recorded, so the
    // repository's own query is the one explained.
    app = postgres(appRoleConnectionString(db, name), {
      max: 1,
      debug: (_connection, query, parameters) => {
        captured.push({ query, parameters: [...parameters] });
      },
    });
    for (const [org, count] of [
      [orgA, 300],
      [orgB, 3000],
    ] as const) {
      await db.sql`INSERT INTO organizations (id, name, slug)
        VALUES (${org}, 'Docs', ${`docs-${org.slice(0, 8)}`})`;
      await seedDocuments(org, count);
    }
    await db.sql`ANALYZE documents`;
    await db.sql`ANALYZE document_versions`;
  }, 120000);

  afterAll(async () => {
    if (app) await app.end();
    if (db) await db.close();
  });

  it("creates the index with the paged query's columns, order and predicate", async () => {
    const indexes = await db.sql<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'documents'
      ORDER BY indexname`;
    const byName = new Map(indexes.map((i) => [i.indexname, i.indexdef]));
    expect(byName.get("documents_live_org_created_id_idx")).toBe(
      "CREATE INDEX documents_live_org_created_id_idx ON public.documents USING btree (organization_id, created_at DESC, id DESC) WHERE (deleted_at IS NULL)",
    );
    // Its leading column covers the old live-documents index.
    expect(byName.has("documents_live_org_idx")).toBe(false);
    expect(byName.has("documents_org_idx")).toBe(true);
  });

  /** A bound value as an SQL literal (the test's own ids, flags, numbers). */
  const literal = (value: unknown): string => {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "boolean" || typeof value === "number")
      return String(value);
    if (Array.isArray(value))
      return `'{${value.map((v) => `"${String(v)}"`).join(",")}}'`;
    return `'${String(value).replaceAll("'", "''")}'`;
  };

  /**
   * Runs the repository's list query for one page, then explains the exact
   * statement it sent. `generic` plans it as a cached prepared statement
   * does after a few runs: without the bound values.
   */
  const explainPage = (generic: boolean, visibility?: DocumentVisibility) =>
    withTenant(app, { organizationId: orgA }, async (tx) => {
      captured.length = 0;
      const rows = await repo.list(tx, {
        page: { limit: 20, offset: 40 },
        visibility,
      });
      const list = captured.find((c) => c.query.includes("FROM documents d"));
      if (!list) throw new Error("the list query was not captured");
      let plan: { "QUERY PLAN": string }[];
      if (generic) {
        await tx`SET LOCAL plan_cache_mode = force_generic_plan`;
        // Simple protocol: the $n belong to the prepared statement.
        await tx.unsafe(`PREPARE documents_page AS ${list.query}`).simple();
        const args = list.parameters.map(literal).join(", ");
        plan = await tx
          .unsafe<{ "QUERY PLAN": string }[]>(
            `EXPLAIN EXECUTE documents_page(${args})`,
          )
          .simple();
        await tx.unsafe("DEALLOCATE documents_page");
      } else {
        plan = await tx.unsafe(
          `EXPLAIN ${list.query}`,
          list.parameters as never[],
        );
      }
      return { rows, plan: plan.map((r) => r["QUERY PLAN"]).join("\n") };
    });

  const cases: [string, boolean, DocumentVisibility | undefined][] = [
    ["custom plan", false, undefined],
    ["generic plan", true, undefined],
    // What the route passes for an organization-wide reader.
    [
      "generic plan, visibility filter",
      true,
      { payslipsOf: "all", personalOf: "all", companyWide: "all" },
    ],
  ];
  for (const [label, generic, visibility] of cases) {
    it(`reads a page in index order, without sorting the page (${label})`, async () => {
      const page = await explainPage(generic, visibility);
      expect(page.rows).toHaveLength(20);
      expect(page.rows.every((r) => r.organizationId === orgA)).toBe(true);
      expect(page.plan).toContain("documents_live_org_created_id_idx");
      // The page order comes from the index. (The latest-version lookup per
      // row still sorts that document's few versions; that is not the page.)
      expect(page.plan).not.toContain("Sort Key: d.created_at");
    });
  }
});
