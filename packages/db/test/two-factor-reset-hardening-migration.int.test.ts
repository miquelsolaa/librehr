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
  "../migrations/0084_two_factor_reset_hardening.sql",
);

// AUTH-001 / AUTH-003 (0084): review follow-ups to 0081.
describe("two-factor reset hardening (0084)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  let migration: string;

  const user = async (tag: string) => {
    const id = randomUUID();
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${id}, ${`${tag}-${id.slice(0, 8)}@example.test`}, 'Hardening')`;
    return id;
  };
  const org = async () => {
    const id = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${id}, 'Hardening org', ${`hard-${id.slice(0, 8)}`})`;
    return id;
  };
  const member = (orgId: string, userId: string) =>
    db.adminSql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${orgId}, ${userId}, 'employee')`;
  const emailOf = async (id: string) =>
    (
      await db.adminSql<{ email: string }[]>`
        SELECT email FROM users WHERE id = ${id}`
    )[0]!.email;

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

  it("lower-cases open verification links so they keep working", async () => {
    const id = await user("link");
    const upper = (await emailOf(id)).toUpperCase();
    const open = `open-${id}`;
    const spent = `spent-${id}`;
    await db.adminSql`INSERT INTO email_verification_tokens
      (user_id, email, token_hash, expires_at, used_at) VALUES
      (${id}, ${upper}, ${open}, now() + interval '1 day', NULL),
      (${id}, ${upper}, ${spent}, now() + interval '1 day', now())`;
    const link = async (hash: string) =>
      db.appSql<{ userId: string }[]>`
        SELECT user_id AS "userId"
        FROM librehr_auth_email_verification_link(${hash})`;
    // An address issued before 0081 no longer matched the account.
    expect(await link(open)).toHaveLength(0);
    await owner.begin((tx) => tx.unsafe(migration));
    expect(await link(open)).toEqual([{ userId: id }]);
    const [left] = await db.adminSql<{ email: string }[]>`
      SELECT email FROM email_verification_tokens WHERE token_hash = ${spent}`;
    expect(left?.email).toBe(upper);
  });

  it("counts any membership elsewhere, lapsed or terminated", async () => {
    const [orgA, orgB] = [await org(), await org()];
    const expired = await user("expired");
    const terminated = await user("terminated");
    const only = await user("only");
    for (const id of [expired, terminated, only]) await member(orgA, id);
    await db.adminSql`INSERT INTO memberships
      (organization_id, user_id, role, access_expires_at)
      VALUES (${orgB}, ${expired}, 'auditor', now() - interval '1 day')`;
    await member(orgB, terminated);
    await db.adminSql`INSERT INTO employees
      (organization_id, user_id, first_name, last_name, email, status, termination_date)
      VALUES (${orgB}, ${terminated}, 'Former', 'Member', 'former@example.test',
        'terminated', '2020-01-31')`;
    const ask = (id: string) =>
      db.appSql.begin(async (tx) => {
        await tx`SELECT set_config('app.current_org', ${orgA}, true)`;
        const [row] = await tx<{ elsewhere: boolean | null }[]>`
          SELECT librehr_auth_member_elsewhere(${id}::uuid) AS elsewhere`;
        return row?.elsewhere;
      });
    expect(await ask(expired)).toBe(true);
    expect(await ask(terminated)).toBe(true);
    expect(await ask(only)).toBe(false);
    // Not a member of the current organization: no answer at all.
    expect(await ask(await user("stranger"))).toBeNull();
  });
});
