import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-005: an invitation creates or links the employee record. Accepting a
// second invitation to the same organization (a role change, a re-invite)
// must reuse the person's record, never add another one: every lookup by
// user would then pick one of the two at random. Runs as librehr_app.
describe("accepting another invitation to the same organization (AUTH-005)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;

  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const password = "a-long-invitee-password";

  async function invite(orgId: string, email: string, role: string) {
    const token = crypto.randomBytes(32).toString("hex");
    await withTenant(
      db.adminSql,
      { organizationId: orgId },
      (tx) =>
        tx`INSERT INTO invitations (email, role, token, expires_at)
           VALUES (${email}, ${role}, ${hashBearerToken(token)}, now() + interval '1 day')`,
    );
    return token;
  }

  const accept = (token: string, name: string, pass = password) =>
    app.request("/v1/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, name, password: pass }),
    });

  const employeesOf = (email: string, orgId: string) =>
    db.adminSql<
      {
        id: string;
        firstName: string;
        lastName: string;
        phone: string | null;
      }[]
    >`SELECT e.id, e.first_name AS "firstName", e.last_name AS "lastName", e.phone
      FROM employees e JOIN users u ON u.id = e.user_id
      WHERE u.email = ${email} AND e.organization_id = ${orgId}
      ORDER BY e.created_at`;

  const roleOf = async (email: string, orgId: string) => {
    const [row] = await db.adminSql<{ role: string }[]>`
      SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE u.email = ${email} AND m.organization_id = ${orgId}`;
    return row?.role;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES
      (${orgA}, 'Reaccept A', ${`reaccept-a-${orgA.slice(0, 8)}`}),
      (${orgB}, 'Reaccept B', ${`reaccept-b-${orgB.slice(0, 8)}`})`;
    app = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new BetterAuthAdapter(db.appSql),
      sessionSecret: "a-secure-test-secret-with-at-least-32-characters",
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("reuses the employee record and only changes the role", async () => {
    const email = `again-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    const first = await accept(
      await invite(orgA, email, "employee"),
      "Aina Soler",
    );
    expect(first.status).toBe(200);
    const [original] = await employeesOf(email, orgA);
    expect(original).toMatchObject({ firstName: "Aina", lastName: "Soler" });
    // HR completes the record in between.
    await db.adminSql`UPDATE employees SET phone = '600000000' WHERE id = ${original!.id}`;

    const second = await accept(
      await invite(orgA, email, "manager"),
      "Someone Else",
    );
    expect(second.status).toBe(200);

    expect(await employeesOf(email, orgA)).toEqual([
      { ...original, phone: "600000000" },
    ]);
    expect(await roleOf(email, orgA)).toBe("manager");
    const [total] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM employees
      WHERE organization_id = ${orgA} AND email = ${email}`;
    expect(total?.n).toBe(1);
  });

  it("still creates one record per organization for the same person", async () => {
    const email = `both-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    expect(
      (await accept(await invite(orgA, email, "employee"), "Pau Roca")).status,
    ).toBe(200);
    expect(
      (await accept(await invite(orgB, email, "employee"), "Pau Roca")).status,
    ).toBe(200);
    expect(await employeesOf(email, orgA)).toHaveLength(1);
    expect(await employeesOf(email, orgB)).toHaveLength(1);
  });

  it("refuses a wrong password on the second invitation and adds nothing", async () => {
    const email = `wrong-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    await accept(await invite(orgA, email, "employee"), "Joan Vila");
    const res = await accept(
      await invite(orgA, email, "admin"),
      "Joan Vila",
      "not-the-password-at-all",
    );
    expect(res.status).toBe(401);
    expect(await employeesOf(email, orgA)).toHaveLength(1);
    expect(await roleOf(email, orgA)).toBe("employee");
  });

  it("the database refuses a second record linked to the same user", async () => {
    const email = `uniq-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    await accept(await invite(orgA, email, "employee"), "Marta Garcia");
    await expect(
      db.adminSql`
        INSERT INTO employees (organization_id, user_id, first_name, last_name, email)
        SELECT ${orgA}, id, 'Marta', 'Copy', email FROM users WHERE email = ${email}`,
    ).rejects.toThrow(/employees_org_user_uidx/);
  });
});
