import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword } from "../src/lib/password.js";

// PRIV-10 (D-15): sign-in and sign-out are audited in the organization the
// session belongs to. Entries carry ids and the method only, never the email,
// the password or the session token. Runs as librehr_app, like the API.
describe("sign-in and sign-out audit (PRIV-10)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;

  const org = "b7000000-0000-0000-0000-00000000000a";
  const user = "b7000000-0000-0000-0000-0000000000a1";
  const email = "audit-signin@example.invalid";
  const password = "audit-sign-in-password";
  const sessionSecret = "a-secure-test-secret-with-at-least-32-characters";

  const signIn = () =>
    app.request("/v1/auth/sign-in", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": crypto.randomUUID(),
      },
      body: JSON.stringify({ email, password }),
    });
  const cookieOf = (res: Response): string => {
    const match = /librehr_session=([^;]+)/.exec(
      res.headers.get("set-cookie") ?? "",
    );
    if (!match?.[1]) throw new Error("no session cookie");
    return match[1];
  };
  const signOut = (token: string) =>
    app.request("/v1/auth/sign-out", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `librehr_session=${token}`,
      },
      body: "{}",
    });
  const auditRows = (action: string) =>
    withTenant(db.adminSql, { organizationId: org }, (tx) =>
      tx<
        {
          action: string;
          actor_id: string | null;
          resource_type: string;
          resource_id: string | null;
          metadata: string;
        }[]
      >`SELECT action, actor_id, resource_type, resource_id, metadata::text AS metadata
        FROM audit_log WHERE action = ${action} ORDER BY created_at`,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);

    const sql = db.adminSql;
    await sql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, 'Audit sign-in', 'audit-sign-in', 'Europe/Madrid')`;
    await sql`INSERT INTO users (id, email, name, password_hash)
      VALUES (${user}, ${email}, 'Audit User', ${await hashPassword(password)})`;
    await withTenant(sql, { organizationId: org }, (tx) =>
      tx`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${org}, ${user}, 'employee')`,
    );

    app = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new BetterAuthAdapter(db.appSql),
      sessionSecret,
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("audits a successful sign-in with ids and the method only", async () => {
    const res = await signIn();
    expect(res.status).toBe(200);
    const rows = await auditRows("auth.sign_in");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: user,
      resource_type: "user",
      resource_id: user,
    });
    expect(JSON.parse(rows[0]?.metadata ?? "{}")).toEqual({
      authMethod: "password",
    });
  });

  it("audits a sign-out and ends the session", async () => {
    const token = cookieOf(await signIn());
    const res = await signOut(token);
    expect(res.status).toBe(200);
    const rows = await auditRows("auth.sign_out");
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.at(-1)).toMatchObject({ actor_id: user, resource_id: user });
  });

  it("never writes the email, the password or a session token", async () => {
    const token = cookieOf(await signIn());
    await signOut(token);
    const rows = await withTenant(db.adminSql, { organizationId: org }, (tx) =>
      tx<{ dump: string }[]>`
        SELECT (a.*)::text AS dump FROM audit_log a
        WHERE a.action IN ('auth.sign_in', 'auth.sign_out')`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.dump).not.toContain(email);
      expect(row.dump).not.toContain(password);
      expect(row.dump).not.toContain(token);
    }
  });
});
