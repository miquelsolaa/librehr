import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import {
  assertRuntimeRole,
  currentRolePrivileges,
  PrivilegedRuntimeRoleError,
} from "../src/db-roles.js";

const OPTIONS = { variable: "DATABASE_URL", expectedRole: "librehr_app" };

// Audit item: the bootstrap superuser was refused by name only, so one with
// another name (the compose default is `librehr`) booted and bypassed RLS.
describe("runtime database role guard", () => {
  let db: TestDatabase | null = null;

  beforeAll(async () => {
    db = await getTestDatabase();
    if (db) await runMigrations(db.connectionString);
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it("refuses a superuser connection whatever its name", async () => {
    if (!db) return;
    expect(await currentRolePrivileges(db.sql)).toMatchObject({
      superuser: true,
    });
    await expect(assertRuntimeRole(db.sql, OPTIONS)).rejects.toBeInstanceOf(
      PrivilegedRuntimeRoleError,
    );
  });

  it("names the variable and the fix, never the connected user", async () => {
    if (!db) return;
    const [row] = await db.sql<{ user: string }[]>`
      SELECT current_user AS "user"`;
    const error = await assertRuntimeRole(db.sql, OPTIONS).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(PrivilegedRuntimeRoleError);
    const message = (error as Error).message;
    expect(message).toContain("DATABASE_URL");
    expect(message).toContain("librehr_app");
    expect(message.includes(` ${row?.user ?? "?"} `)).toBe(false);
  });

  it("refuses a NOSUPERUSER role that has BYPASSRLS", async () => {
    if (!db) return;
    await db.sql.unsafe(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guard_bypass_role') THEN
          CREATE ROLE guard_bypass_role NOLOGIN NOSUPERUSER BYPASSRLS;
        END IF;
      END $$;`);
    const reserved = await db.sql.reserve();
    try {
      await reserved.unsafe("SET ROLE guard_bypass_role");
      expect(await currentRolePrivileges(reserved)).toEqual({
        superuser: false,
        bypassRls: true,
      });
      await expect(assertRuntimeRole(reserved, OPTIONS)).rejects.toBeInstanceOf(
        PrivilegedRuntimeRoleError,
      );
    } finally {
      await reserved.unsafe("RESET ROLE");
      reserved.release();
    }
  });

  it("accepts the runtime roles the API and the worker use", async () => {
    if (!db?.productionLayout) return;
    const app = await db.appSql();
    expect(await currentRolePrivileges(app)).toEqual({
      superuser: false,
      bypassRls: false,
    });
    await expect(assertRuntimeRole(app, OPTIONS)).resolves.toBeUndefined();
    await expect(
      assertRuntimeRole(await db.workerSql(), {
        variable: "WORKER_DATABASE_URL",
        expectedRole: "librehr_worker",
      }),
    ).resolves.toBeUndefined();
  });
});
