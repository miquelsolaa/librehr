import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { TokenRepository } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { resetTwoFactor } from "../src/lib/reset-two-factor.js";

// AUTH-003 (finding 13): the operator's reset-two-factor command, for the
// accounts an administrator cannot reset (their own, a sole admin, members
// of several organizations).
describe("operator two-factor reset", () => {
  let db: TestDatabase;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const enable = (id: string) => db.sql`
    UPDATE users SET two_factor_enabled = true, two_factor_secret = 'sealed',
      two_factor_recovery_codes = '["code"]', two_factor_last_step = 3
    WHERE id = ${id}`;
  const token = (orgId: string, userId: string, name: string) => db.sql`
    INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
    VALUES (${orgId}, ${userId}, ${name}, ${TokenRepository.hashToken(`lhr_test_${name}`)},
      'lhr_test', ${db.sql.json(["read"])})`;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "reset-2fa-a");
    b = await seedScopedOrg(db.sql, "reset-2fa-b");
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("clears the factor, sessions and tokens in every organization and audits each", async () => {
    const who = a.admin;
    await db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${b.orgId}, ${who.id}, 'employee')`;
    await enable(who.id);
    await enable(b.admin.id);
    await db.sql`INSERT INTO sessions (user_id, token, expires_at) VALUES
      (${who.id}, 'reset-2fa-own', now() + interval '1 day'),
      (${b.admin.id}, 'reset-2fa-other', now() + interval '1 day')`;
    await token(a.orgId, who.id, "reset-a");
    await token(b.orgId, who.id, "reset-b");

    expect(
      await resetTwoFactor(await db.appSql(), ` ${who.email.toUpperCase()} `),
    ).toBe(true);

    const [user] = await db.sql<
      { enabled: boolean; secret: string | null; codes: unknown }[]
    >`SELECT two_factor_enabled AS enabled, two_factor_secret AS secret,
        two_factor_recovery_codes AS codes FROM users WHERE id = ${who.id}`;
    expect(user).toEqual({ enabled: false, secret: null, codes: null });
    const sessions = await db.sql<{ token: string }[]>`
      SELECT token FROM sessions WHERE token LIKE 'reset-2fa-%'`;
    expect(sessions.map((s) => s.token)).toEqual(["reset-2fa-other"]);
    const [tokens] = await db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM personal_access_tokens WHERE user_id = ${who.id}`;
    expect(tokens?.n).toBe(0);
    const audits = await db.sql<
      { organizationId: string; actorId: string | null; metadata: unknown }[]
    >`SELECT organization_id AS "organizationId", actor_id AS "actorId", metadata
      FROM audit_log WHERE action = 'auth.2fa.reset' AND resource_id = ${who.id}
      ORDER BY organization_id`;
    expect(audits).toEqual(
      [a.orgId, b.orgId].sort().map((organizationId) => ({
        organizationId,
        actorId: null,
        metadata: { operator: true, tokensRevoked: 1 },
      })),
    );
    // Nobody else's factor changed.
    const [other] = await db.sql<{ enabled: boolean }[]>`
      SELECT two_factor_enabled AS enabled FROM users WHERE id = ${b.admin.id}`;
    expect(other?.enabled).toBe(true);
  });

  it("answers false for an unknown address", async () => {
    expect(
      await resetTwoFactor(await db.appSql(), "nobody@example.invalid"),
    ).toBe(false);
  });
});
