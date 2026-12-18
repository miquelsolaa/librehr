import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import {
  DSR_COLUMN_COVERAGE,
  DSR_TABLE_COVERAGE,
} from "../src/repositories/dsr-coverage.js";

// Drift guard (audit finding 36, ADM-004): a migration that adds a column
// identifying a person must classify it in DSR_COLUMN_COVERAGE, as exported
// by the data-subject export or deliberately left out with a reason.
describe("DSR export coverage drift guard", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const personColumns = async (): Promise<string[]> => {
    const rows = await db.sql<{ key: string }[]>`
      SELECT DISTINCT c.table_name || '.' || c.column_name AS key
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      LEFT JOIN information_schema.key_column_usage k
        ON k.table_schema = c.table_schema AND k.table_name = c.table_name
       AND k.column_name = c.column_name
      LEFT JOIN information_schema.referential_constraints rc
        ON rc.constraint_schema = k.constraint_schema
       AND rc.constraint_name = k.constraint_name
      LEFT JOIN information_schema.constraint_column_usage u
        ON u.constraint_schema = rc.unique_constraint_schema
       AND u.constraint_name = rc.unique_constraint_name
      WHERE c.table_schema = 'public'
        AND t.table_type = 'BASE TABLE'
        AND (
          (u.table_name IN ('employees', 'users') AND u.column_name = 'id')
          OR c.column_name ~ '^(.*_)?(employee|user)_id$'
          OR c.column_name ~ '^(actor_id|email|recipient)$'
          OR c.column_name ~ '_by(_id)?$'
        )
      ORDER BY 1
    `;
    return rows.map((r) => r.key);
  };

  it("classifies every column that identifies a person", async () => {
    const missing = (await personColumns()).filter(
      (key) => !(key in DSR_COLUMN_COVERAGE),
    );
    expect(
      missing,
      "Export these columns in the DSR export or add them to DSR_COLUMN_COVERAGE with a reason",
    ).toEqual([]);
  });

  it("has no stale entries", async () => {
    const actual = new Set(await personColumns());
    const stale = Object.keys(DSR_COLUMN_COVERAGE).filter(
      (key) => !actual.has(key),
    );
    expect(stale).toEqual([]);
    const tables = await db.sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const names = new Set(tables.map((t) => t.table_name));
    expect(
      Object.keys(DSR_TABLE_COVERAGE).filter((t) => !names.has(t)),
    ).toEqual([]);
  });

  it("gives a reason for every exclusion", () => {
    for (const entry of [
      ...Object.values(DSR_COLUMN_COVERAGE),
      ...Object.values(DSR_TABLE_COVERAGE),
    ]) {
      if ("excluded" in entry)
        expect(entry.excluded.length).toBeGreaterThan(20);
    }
  });
});
