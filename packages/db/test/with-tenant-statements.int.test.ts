import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { withTenant, type TenantContext } from "../src/with-tenant.js";

/**
 * withTenant is on every request path: its settings must cost one round trip
 * and behave exactly as the three separate `set_config` statements did.
 */
describe("withTenant session settings", () => {
  let db: TestDatabase | null = null;
  let sql: Sql;
  let statements: string[] = [];

  const org = "c0000000-0000-0000-0000-00000000a001";
  const user = "c0000000-0000-0000-0000-00000000a002";

  beforeAll(async () => {
    db = await getTestDatabase();
    if (!db) return;
    // One connection, so "set earlier in this session" is under test too.
    sql = postgres(db.connectionString, {
      max: 1,
      debug: (_connection, query) => {
        statements.push(query);
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    await sql.end({ timeout: 5 });
    await db.close();
  });

  const read = (ctx: TenantContext) => {
    statements = [];
    return withTenant(sql, ctx, async (tx) => {
      const settingStatements = statements.filter((q) =>
        q.includes("set_config"),
      ).length;
      const [row] = await tx<
        { org: string | null; usr: string | null; role: string | null }[]
      >`
        SELECT current_setting('app.current_org', true) AS org,
               current_setting('app.current_user', true) AS usr,
               current_setting('app.current_role', true) AS role
      `;
      return { settingStatements, ...row! };
    });
  };

  it("leaves absent settings unset, in one statement", async () => {
    if (!db) return;
    // First use of this connection: nothing was ever set, so unset is NULL.
    expect(await read({ organizationId: org })).toEqual({
      settingStatements: 1,
      org,
      usr: null,
      role: null,
    });
  });

  it("sets organization, user and role in one statement", async () => {
    if (!db) return;
    expect(
      await read({ organizationId: org, userId: user, role: "admin" }),
    ).toEqual({ settingStatements: 1, org, usr: user, role: "admin" });
    expect(await read({ organizationId: org, userId: user })).toMatchObject({
      settingStatements: 1,
      usr: user,
    });
  });

  it("keeps every setting local to its transaction", async () => {
    if (!db) return;
    await read({ organizationId: org, userId: user, role: "admin" });
    const [after] = await sql<
      { org: string | null; usr: string | null; role: string | null }[]
    >`
      SELECT current_setting('app.current_org', true) AS org,
             current_setting('app.current_user', true) AS usr,
             current_setting('app.current_role', true) AS role
    `;
    // A custom setting reverts to the empty string once it has been set
    // locally on the connection; either way no value survives the commit.
    expect([after!.org, after!.usr, after!.role].map((v) => v ?? "")).toEqual([
      "",
      "",
      "",
    ]);
    // The next tenant on the same connection does not inherit user or role.
    const next = await read({ organizationId: org });
    expect([next.usr ?? "", next.role ?? ""]).toEqual(["", ""]);
  });
});
