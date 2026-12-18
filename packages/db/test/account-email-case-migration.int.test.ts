import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = path.resolve(
  __dirname,
  "../migrations/0081_account_email_case_and_2fa_reset.sql",
);

// AUTH-001 (0081): stored addresses are lower case; the functions behind the
// 2FA reset.
describe("account email case and 2FA reset functions (0081)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let migration: string;

  const user = async (email: string) => {
    const id = randomUUID();
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${id}, ${email}, 'Case Test')`;
    return id;
  };
  const emailOf = async (id: string) =>
    (
      await db.adminSql<{ email: string }[]>`
        SELECT email FROM users WHERE id = ${id}`
    )[0]?.email;
  const org = async () => {
    const id = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${id}, 'Case org', ${`case-${id.slice(0, 8)}`})`;
    return id;
  };
  const member = (orgId: string, userId: string) =>
    db.adminSql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${orgId}, ${userId}, 'employee')`;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for migration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    migration = fs.readFileSync(MIGRATION_PATH, "utf-8");
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("lower-cases stored addresses, then keeps them in lower case", async () => {
    const tag = randomUUID().slice(0, 8);
    const email = await owner.begin(async (tx) => {
      await tx`ALTER TABLE users DROP CONSTRAINT users_email_lower_check`;
      await tx`ALTER TABLE users DISABLE TRIGGER users_normalize_email`;
      const id = randomUUID();
      await tx`INSERT INTO users (id, email, name)
        VALUES (${id}, ${` Ana.${tag}@Example.TEST `}, 'Case Test')`;
      await tx.unsafe(migration);
      const [row] = await tx<{ email: string }[]>`
        SELECT email FROM users WHERE id = ${id}`;
      await tx`DELETE FROM users WHERE id = ${id}`;
      return row?.email;
    });
    expect(email).toBe(`ana.${tag}@example.test`);
    // Later writes are normalised, inserts and updates alike.
    const id = await user(` Bo.${tag}@Example.test`);
    expect(await emailOf(id)).toBe(`bo.${tag}@example.test`);
    await db.adminSql`UPDATE users SET email = ${`Cy.${tag}@EXAMPLE.test`}
      WHERE id = ${id}`;
    expect(await emailOf(id)).toBe(`cy.${tag}@example.test`);
    // So an address differing only by case is the same address.
    await expect(user(`CY.${tag}@example.test`)).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("stops on accounts that differ only by case, naming no address", async () => {
    const tag = randomUUID().slice(0, 8);
    const failure = await owner
      .begin(async (tx) => {
        await tx`ALTER TABLE users DROP CONSTRAINT users_email_lower_check`;
        await tx`ALTER TABLE users DISABLE TRIGGER users_normalize_email`;
        await tx`INSERT INTO users (id, email, name) VALUES
          (${randomUUID()}, ${`Bo.${tag}@example.test`}, 'Twin U'),
          (${randomUUID()}, ${`bo.${tag}@example.test`}, 'Twin L')`;
        await tx.unsafe(migration);
      })
      .then(
        () => null,
        (error: unknown) => error as { message: string },
      );
    expect(failure?.message).toMatch(/^0081: 2 accounts share/);
    expect(failure?.message).not.toContain(tag);
    // Rolled back: the trigger and the constraint are still there.
    const id = await user(`Dee.${tag}@example.test`);
    expect(await emailOf(id)).toBe(`dee.${tag}@example.test`);
  });

  it("runs again on a migrated database", async () => {
    await owner.begin((tx) => tx.unsafe(migration));
  });

  it("tells whether a member of the current organization belongs elsewhere", async () => {
    const [orgA, orgB] = [await org(), await org()];
    const only = await user(`only-${randomUUID()}@example.test`);
    const both = await user(`both-${randomUUID()}@example.test`);
    const stranger = await user(`stranger-${randomUUID()}@example.test`);
    await member(orgA, only);
    await member(orgA, both);
    await member(orgB, both);
    await member(orgB, stranger);
    const ask = (id: string) =>
      db.appSql.begin(async (tx) => {
        await tx`SELECT set_config('app.current_org', ${orgA}, true)`;
        const [row] = await tx<{ elsewhere: boolean | null }[]>`
          SELECT librehr_auth_member_elsewhere(${id}::uuid) AS elsewhere`;
        return row?.elsewhere;
      });
    expect(await ask(only)).toBe(false);
    expect(await ask(both)).toBe(true);
    // Not a member of the current organization: no answer at all.
    expect(await ask(stranger)).toBeNull();
  });

  it("resets an account's 2FA for the operator and lists its organizations", async () => {
    const orgA = await org();
    const id = await user(`reset-${randomUUID()}@example.test`);
    await member(orgA, id);
    await db.adminSql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = 'sealed', two_factor_recovery_codes = '["x"]',
      two_factor_last_step = 42 WHERE id = ${id}`;
    await db.adminSql`INSERT INTO sessions (user_id, token, expires_at)
      VALUES (${id}, ${`tok-${id}`}, now() + interval '1 hour')`;
    const email = ` ${(await emailOf(id))!.toUpperCase()}`;
    const rows = await db.appSql<
      { userId: string; organizationId: string | null }[]
    >`SELECT user_id AS "userId", organization_id AS "organizationId"
      FROM librehr_auth_reset_two_factor(${email})`;
    expect(rows).toEqual([{ userId: id, organizationId: orgA }]);
    const [after] = await db.adminSql<
      { enabled: boolean; secret: string | null; step: string | null }[]
    >`SELECT two_factor_enabled AS enabled, two_factor_secret AS secret,
        two_factor_last_step AS step FROM users WHERE id = ${id}`;
    expect(after).toEqual({ enabled: false, secret: null, step: null });
    const [sessions] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM sessions WHERE user_id = ${id}`;
    expect(sessions?.n).toBe(0);
    expect(
      await db.appSql`SELECT * FROM librehr_auth_reset_two_factor('nobody@example.test')`,
    ).toHaveLength(0);
  });
});
