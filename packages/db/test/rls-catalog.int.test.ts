import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { RLS_EXEMPT, TENANT_TABLES } from "../src/rls/helpers.js";
import {
  TimeRepository,
  type TimeChainSigner,
} from "../src/repositories/time.repository.js";

// Drift guard: a migration that adds a table with organization_id must also
// add it to TENANT_TABLES (so rls-isolation.int.test.ts checks RLS is forced)
// or to RLS_EXEMPT with a reason. Restricted to the public schema so pg-boss
// or extension tables in other schemas never trip it.
describe("RLS catalog drift guard", () => {
  let db: TestDatabase;
  let app: Sql;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for RLS catalog tests");
    db = database;
    await runMigrations(db.connectionString);
    app = await db.appSql();
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const orgScopedTables = async (): Promise<string[]> => {
    const rows = await db.sql<{ table_name: string }[]>`
      SELECT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public'
        AND c.column_name = 'organization_id'
        AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name
    `;
    return rows.map((r) => r.table_name);
  };

  it("lists every public table with organization_id in TENANT_TABLES or RLS_EXEMPT", async () => {
    const tenant = new Set<string>(TENANT_TABLES);
    const missing = (await orgScopedTables()).filter(
      (table) => !tenant.has(table) && !(table in RLS_EXEMPT),
    );
    expect(
      missing,
      "Add these tables to TENANT_TABLES (with forced RLS) or to RLS_EXEMPT with a reason",
    ).toEqual([]);
  });

  it("has no stale or overlapping entries", async () => {
    const actual = new Set(await orgScopedTables());
    const tenantOverlap = Object.keys(RLS_EXEMPT).filter((table) =>
      (TENANT_TABLES as readonly string[]).includes(table),
    );
    expect(tenantOverlap, "A table cannot be both tenant and exempt").toEqual(
      [],
    );
    const unknown = [...TENANT_TABLES, ...Object.keys(RLS_EXEMPT)].filter(
      (table) => !actual.has(table),
    );
    expect(
      unknown,
      "Entries without a public organization_id table must be removed",
    ).toEqual([]);
    expect(new Set(TENANT_TABLES).size).toBe(TENANT_TABLES.length);
    for (const [table, reason] of Object.entries(RLS_EXEMPT)) {
      expect(reason.trim(), `RLS_EXEMPT.${table} needs a reason`).not.toBe("");
    }
  });

  it("hides another tenant's time_event_chain_heads rows from librehr_app", async () => {
    const orgA = "e0000000-0000-4000-8000-00000000000a";
    const orgB = "e0000000-0000-4000-8000-00000000000b";
    const empA = "e1111111-1111-4111-8111-11111111111a";
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES
      (${orgA}, 'Catalog A', 'rls-catalog-a'), (${orgB}, 'Catalog B', 'rls-catalog-b')`;
    await db.sql`INSERT INTO employees (id, organization_id, first_name, last_name, email)
      VALUES (${empA}, ${orgA}, 'Chain', 'Head', 'chain.head@example.invalid')`;

    const sign: TimeChainSigner = (link) =>
      createHash("sha256").update(JSON.stringify(link)).digest("hex");
    await withTenant(app, { organizationId: orgA }, (tx) =>
      new TimeRepository().appendEvent(tx, sign, {
        organizationId: orgA,
        employeeId: empA,
        eventType: "clock_in",
        source: "web",
        actorId: empA,
      }),
    );

    const own = await withTenant(
      app,
      { organizationId: orgA },
      (tx) =>
        tx`SELECT employee_id FROM time_event_chain_heads WHERE employee_id = ${empA}`,
    );
    expect(own).toHaveLength(1);

    const foreign = await withTenant(
      app,
      { organizationId: orgB },
      (tx) =>
        tx`SELECT employee_id FROM time_event_chain_heads WHERE employee_id = ${empA}`,
    );
    expect(foreign).toHaveLength(0);
  });
});
