import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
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
  // The command connects as the schema owner (DATABASE_MIGRATION_URL).
  let owner: Sql;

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
    owner = postgres(db.connectionString, { max: 2, onnotice: () => {} });
  }, 60000);
  afterAll(async () => {
    if (owner) await owner.end();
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

    expect(await resetTwoFactor(owner, ` ${who.email.toUpperCase()} `)).toEqual(
      { status: "reset", ssoLifted: 0 },
    );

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
    expect(await resetTwoFactor(owner, "nobody@example.invalid")).toEqual({
      status: "not_found",
    });
  });

  it("is not available to the runtime role", async () => {
    await enable(b.peer.id);
    await expect(
      resetTwoFactor(await db.appSql(), b.peer.email),
    ).rejects.toThrow(/permission denied/i);
    const [row] = await db.sql<{ enabled: boolean }[]>`
      SELECT two_factor_enabled AS enabled FROM users WHERE id = ${b.peer.id}`;
    expect(row?.enabled).toBe(true);
  });

  describe("the only break-glass admin of an organization that requires SSO", () => {
    let org: ScopedOrgFixture;
    const enforcing = async () =>
      (
        await db.sql<{ enforce: boolean }[]>`
          SELECT enforce_sso AS enforce FROM sso_configurations
          WHERE organization_id = ${org.orgId}`
      )[0]?.enforce;
    const factor = async () =>
      (
        await db.sql<{ enabled: boolean }[]>`
          SELECT two_factor_enabled AS enabled FROM users WHERE id = ${org.admin.id}`
      )[0]?.enabled;

    beforeAll(async () => {
      org = await seedScopedOrg(db.sql, "reset-2fa-sso");
      await enable(org.admin.id);
      await db.sql`INSERT INTO sessions (user_id, token, expires_at)
        VALUES (${org.admin.id}, 'reset-2fa-sso', now() + interval '1 day')`;
      await db.sql`INSERT INTO sso_configurations
        (organization_id, provider, client_id, client_secret, issuer_url,
         enabled, enforce_sso, allowed_domains)
        VALUES (${org.orgId}, 'generic_oidc', 'client', 'stored-secret-value',
          'https://idp.example.invalid', true, true, ${db.sql.json(["fixture.invalid"])})`;
    });

    it("refuses and changes nothing without the explicit option", async () => {
      expect(await resetTwoFactor(owner, org.admin.email)).toEqual({
        status: "sso_break_glass",
        organizations: 1,
      });
      expect(await factor()).toBe(true);
      expect(await enforcing()).toBe(true);
      const [sessions] = await db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM sessions WHERE token = 'reset-2fa-sso'`;
      expect(sessions?.n).toBe(1);
    });

    it("turns 'Require SSO' off there when asked, and audits both", async () => {
      expect(
        await resetTwoFactor(owner, org.admin.email, {
          liftSsoEnforcement: true,
        }),
      ).toEqual({ status: "reset", ssoLifted: 1 });
      expect(await factor()).toBe(false);
      expect(await enforcing()).toBe(false);
      const audits = await db.sql<
        { action: string; actorId: string | null; metadata: unknown }[]
      >`SELECT action, actor_id AS "actorId", metadata FROM audit_log
        WHERE organization_id = ${org.orgId}
          AND action IN ('sso_config.updated', 'auth.2fa.reset')
        ORDER BY action DESC`;
      expect(audits).toEqual([
        {
          action: "sso_config.updated",
          actorId: null,
          metadata: {
            enforceSso: false,
            previousEnforceSso: true,
            source: "operator_reset_two_factor",
          },
        },
        {
          action: "auth.2fa.reset",
          actorId: null,
          metadata: { operator: true, tokensRevoked: 0 },
        },
      ]);
    });

    it("leaves enforcement on when another break-glass admin remains", async () => {
      await db.sql`UPDATE sso_configurations SET enforce_sso = true
        WHERE organization_id = ${org.orgId}`;
      await enable(org.admin.id);
      await db.sql`UPDATE memberships SET role = 'admin'
        WHERE organization_id = ${org.orgId} AND user_id = ${org.manager.id}`;
      await enable(org.manager.id);
      expect(
        await resetTwoFactor(owner, org.admin.email, {
          liftSsoEnforcement: true,
        }),
      ).toEqual({ status: "reset", ssoLifted: 0 });
      expect(await enforcing()).toBe(true);
    });
  });
});
