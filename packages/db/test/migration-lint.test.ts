import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  lintMigration,
  lintMigrationsDir,
  stripSqlComments,
} from "../src/migration-lint.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../migrations");

// Decision D12 (sec-db finding 6): no migration may set a role password from a
// literal or swallow every error, as 0015 did.
describe("migration lint", () => {
  it("passes every migration in the repository", () => {
    expect(lintMigrationsDir(MIGRATIONS_DIR)).toEqual([]);
  });

  it.each([
    ["CREATE ROLE r WITH LOGIN PASSWORD 'secret';"],
    ["ALTER ROLE librehr_app password 'librehr_dev_password';"],
    ["ALTER ROLE r PASSWORD E'secret';"],
    ["ALTER ROLE r PASSWORD $$secret$$;"],
    ["ALTER ROLE r PASSWORD $pw$secret$pw$;"],
  ])("rejects a password literal: %s", (sql) => {
    expect(lintMigration("0099_new.sql", sql)).toMatchObject([
      { file: "0099_new.sql", line: 1, rule: "password-literal" },
    ]);
  });

  it.each([
    ["DO $$ BEGIN PERFORM 1; EXCEPTION WHEN OTHERS THEN NULL; END $$;"],
    ["DO $$ BEGIN\n  PERFORM 1;\nexception when others then\n  null;\nEND $$;"],
    [
      "DO $$ BEGIN PERFORM 1; EXCEPTION WHEN duplicate_object OR OTHERS THEN NULL; END $$;",
    ],
  ])("rejects a swallowed exception: %s", (sql) => {
    expect(lintMigration("0099_new.sql", sql)).toMatchObject([
      { rule: "swallowed-exception" },
    ]);
  });

  it("allows catching a specific condition and passwords without literals", () => {
    const sql = [
      "DO $$ BEGIN",
      "  CREATE TYPE t AS ENUM ('a');",
      "EXCEPTION WHEN duplicate_object THEN NULL;",
      "END $$;",
      "CREATE TABLE password_reset_tokens (id uuid);",
      "ALTER ROLE r PASSWORD NULL;",
    ].join("\n");
    expect(lintMigration("0099_new.sql", sql)).toEqual([]);
  });

  it("ignores comments and reports the line of a match", () => {
    const sql = [
      "-- 0015 ran CREATE ROLE ... PASSWORD 'librehr_dev_password'",
      "/* and EXCEPTION WHEN OTHERS THEN NULL",
      "   around its grants */",
      "SELECT 1;",
      "ALTER ROLE r PASSWORD 'x';",
    ].join("\n");
    expect(stripSqlComments(sql).split("\n")).toHaveLength(5);
    expect(lintMigration("0099_new.sql", sql)).toMatchObject([
      { line: 5, rule: "password-literal" },
    ]);
  });

  it("grandfathers 0015 only", () => {
    const sql =
      "CREATE ROLE r PASSWORD 'x'; DO $$ BEGIN NULL; EXCEPTION WHEN OTHERS THEN NULL; END $$;";
    expect(
      lintMigration("0015_tenant_column_defaults_and_roles.sql", sql),
    ).toEqual([]);
    expect(lintMigration("0016_department_coverage.sql", sql)).toHaveLength(2);
  });
});
