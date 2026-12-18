import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  getTestDatabase,
  seedScopedOrg,
  type TestDatabase,
} from "@librehr/testing";
import { withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createPasswordResetToken } from "../src/lib/password-reset.js";
import { recoverAccount } from "../src/lib/recover-account.js";
import { verifyPassword } from "../src/lib/password.js";

describe("operator account recovery", () => {
  let db: TestDatabase;
  // The command connects as the schema owner (DATABASE_MIGRATION_URL).
  let owner: Sql;
  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database)
      throw new Error("Docker is required for account recovery tests");
    db = database;
    await runMigrations(db.connectionString);
    owner = postgres(db.connectionString, { max: 2, onnotice: () => {} });
  }, 30000);
  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
  });

  it("stores a password hash and revokes all sessions only for the recovered account", async () => {
    const users = await db.sql<
      { id: string; email: string }[]
    >`INSERT INTO users (email, name, password_hash) VALUES ('recover@example.invalid', 'Recovery', 'legacy-password'), ('unrelated@example.invalid', 'Other', 'legacy-password') RETURNING id, email`;
    const recovered = users.find(
      (item) => item.email === "recover@example.invalid",
    )!;
    const other = users.find(
      (item) => item.email === "unrelated@example.invalid",
    )!;
    await db.sql`INSERT INTO sessions (user_id, token, expires_at) VALUES (${recovered.id}, 'session-recover', now() + interval '1 day'), (${other.id}, 'session-other', now() + interval '1 day')`;
    expect(
      await recoverAccount(owner, recovered.email, "new-password-123"),
    ).toBe(true);
    const records = await db.sql<
      { password_hash: string }[]
    >`SELECT password_hash FROM users WHERE id = ${recovered.id}`;
    expect(records[0]?.password_hash).not.toBe("new-password-123");
    expect(
      await verifyPassword(
        "new-password-123",
        records[0]?.password_hash ?? null,
      ),
    ).toBe(true);
    const sessions = await db.sql<
      { token: string }[]
    >`SELECT token FROM sessions ORDER BY token`;
    expect(sessions.map((session) => session.token)).toEqual(["session-other"]);
  });

  it("revokes only the recovered user's tokens and pending reset links across organizations", async () => {
    const a = await seedScopedOrg(db.sql, "recovery-a");
    const b = await seedScopedOrg(db.sql, "recovery-b");
    await db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${b.orgId}, ${a.admin.id}, 'employee')`;
    for (const [org, user, token] of [
      [a.orgId, a.admin.id, "recovery-token-a"],
      [b.orgId, a.admin.id, "recovery-token-b"],
      [b.orgId, b.admin.id, "recovery-token-other"],
    ]) {
      await withTenant(
        db.sql,
        { organizationId: org! },
        (tx) => tx`
        INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix, scopes)
        VALUES (${user!}, 'Recovery fixture', ${token!}, 'lhr_test', '["read"]'::jsonb)`,
      );
    }
    await db.sql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES (${a.admin.id}, 'reset-a', now() + interval '1 hour'),
             (${b.admin.id}, 'reset-b', now() + interval '1 hour')`;
    expect(
      await recoverAccount(owner, a.admin.email, "recovered-password"),
    ).toBe(true);
    const tokens = await db.sql<{ token_hash: string }[]>`
      SELECT token_hash FROM personal_access_tokens ORDER BY token_hash`;
    expect(tokens.map((row) => row.token_hash)).toEqual([
      "recovery-token-other",
    ]);
    const links = await db.sql<{ token_hash: string; used_at: Date | null }[]>`
      SELECT token_hash, used_at FROM password_reset_tokens ORDER BY token_hash`;
    expect(links[0]?.used_at).not.toBeNull();
    expect(links[1]?.used_at).toBeNull();
    const audit = await db.sql<
      { organization_id: string; actor_id: string | null }[]
    >`
      SELECT organization_id, actor_id FROM audit_log
      WHERE action = 'token.revoke'
      ORDER BY organization_id`;
    expect(audit).toHaveLength(2);
    expect(audit.map((row) => row.organization_id).sort()).toEqual(
      [a.orgId, b.orgId].sort(),
    );
    expect(audit.every((row) => row.actor_id === null)).toBe(true);
  });

  it("rolls back the password and all revocations when audit insertion fails", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-rollback");
    await db.sql`UPDATE users SET password_hash = 'old-hash' WHERE id = ${org.admin.id}`;
    await db.sql`INSERT INTO sessions (user_id, token, expires_at)
      VALUES (${org.admin.id}, 'rollback-session', now() + interval '1 day')`;
    await db.sql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES (${org.admin.id}, 'rollback-link', now() + interval '1 hour')`;
    await withTenant(
      db.sql,
      { organizationId: org.orgId },
      (tx) => tx`
      INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix, scopes)
      VALUES (${org.admin.id}, 'Recovery fixture', 'rollback-token', 'lhr_test', '["read"]'::jsonb)`,
    );
    await db.sql.unsafe(`
      CREATE FUNCTION public.test_recovery_audit_failure() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.action = 'token.revoke' THEN RAISE EXCEPTION 'fixture failure'; END IF;
        RETURN NEW;
      END $$`);
    await db.sql.unsafe(`CREATE TRIGGER test_recovery_audit_failure
      BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION public.test_recovery_audit_failure()`);
    try {
      await expect(
        recoverAccount(owner, org.admin.email, "recovered-password"),
      ).rejects.toThrow();
      const [row] = await db.sql<
        {
          password_hash: string;
          sessions: number;
          tokens: number;
          links: number;
        }[]
      >`
        SELECT password_hash,
          (SELECT count(*)::int FROM sessions WHERE user_id = ${org.admin.id}) AS sessions,
          (SELECT count(*)::int FROM personal_access_tokens WHERE user_id = ${org.admin.id}) AS tokens,
          (SELECT count(*)::int FROM password_reset_tokens WHERE user_id = ${org.admin.id} AND used_at IS NULL) AS links
        FROM users WHERE id = ${org.admin.id}`;
      expect(row).toEqual({
        password_hash: "old-hash",
        sessions: 1,
        tokens: 1,
        links: 1,
      });
    } finally {
      await db.sql.unsafe(
        "DROP TRIGGER test_recovery_audit_failure ON audit_log",
      );
      await db.sql.unsafe("DROP FUNCTION public.test_recovery_audit_failure()");
    }
  });

  it("revokes a reset link issued while recovery is waiting for the account lock", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-link-race");
    let recovery: Promise<boolean> | undefined;
    await db.sql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM users WHERE id = ${org.admin.id} FOR UPDATE`;
      recovery = recoverAccount(owner, org.admin.email, "race-password");
      await vi.waitFor(
        async () => {
          const [row] = await db.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if (!row?.n) throw new Error("recovery has not blocked");
        },
        { timeout: 5000, interval: 20 },
      );
      await tx`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
        VALUES (${org.admin.id}, 'race-reset-link', now() + interval '1 hour')`;
    });
    expect(await recovery).toBe(true);
    const [link] = await db.sql<{ used_at: Date | null }[]>`
      SELECT used_at FROM password_reset_tokens WHERE token_hash = 'race-reset-link'`;
    expect(link?.used_at).not.toBeNull();
  });

  it("revokes a token issued while recovery waits for the initiating session", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-token-race");
    await db.sql`INSERT INTO sessions (user_id, token, expires_at)
      VALUES (${org.admin.id}, 'race-session', now() + interval '1 day')`;
    let recovery: Promise<boolean> | undefined;
    await db.sql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM users WHERE id = ${org.admin.id} FOR KEY SHARE`;
      await tx`SELECT id FROM sessions WHERE token = 'race-session' FOR KEY SHARE`;
      recovery = recoverAccount(owner, org.admin.email, "race-password");
      await vi.waitFor(
        async () => {
          const [row] = await db.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if (!row?.n) throw new Error("recovery has not blocked");
        },
        { timeout: 5000, interval: 20 },
      );
      await tx`SELECT set_config('app.current_org', ${org.orgId}, true)`;
      await tx`INSERT INTO personal_access_tokens (user_id, name, token_hash, prefix, scopes)
        VALUES (${org.admin.id}, 'Recovery race', 'race-pat', 'lhr_test', '["read"]'::jsonb)`;
    });
    expect(await recovery).toBe(true);
    const tokens =
      await db.sql`SELECT id FROM personal_access_tokens WHERE token_hash = 'race-pat'`;
    expect(tokens).toHaveLength(0);
  });

  it("refuses a reset-link request begun before an account recovery commits", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-link-waiter");
    await db.sql`UPDATE users SET password_hash = 'old-hash', email_verified = true
      WHERE id = ${org.admin.id}`;
    let pending: ReturnType<typeof createPasswordResetToken> | undefined;
    await db.sql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`UPDATE users SET password_hash = 'new-hash' WHERE id = ${org.admin.id}`;
      pending = createPasswordResetToken(await db.appSql(), org.admin.email);
      await vi.waitFor(
        async () => {
          const [row] = await db.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if (!row?.n) throw new Error("reset-link request has not blocked");
        },
        { timeout: 5000, interval: 20 },
      );
    });
    expect(await pending).toBeNull();
    expect(
      await db.sql`SELECT id FROM password_reset_tokens WHERE user_id = ${org.admin.id}`,
    ).toHaveLength(0);
  });

  it("refuses token issuance waiting behind session revocation", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-token-waiter");
    await db.sql`INSERT INTO sessions (user_id, token, expires_at)
      VALUES (${org.admin.id}, 'waiting-session', now() + interval '1 day')`;
    let pending: Promise<boolean> | undefined;
    const app = await db.appSql();
    await db.sql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`UPDATE users SET password_hash = 'new-hash' WHERE id = ${org.admin.id}`;
      await tx`DELETE FROM sessions WHERE token = 'waiting-session'`;
      pending = app.begin(async (request) => {
        await request`SELECT id FROM users WHERE id = ${org.admin.id} FOR KEY SHARE`;
        // The token route checks liveness through this function (TEN-1, 0057).
        const [live] = await request<{ live: boolean }[]>`
          SELECT public.librehr_auth_session_is_live(${org.admin.id}::uuid, 'waiting-session') AS live`;
        return live?.live === true;
      });
      await vi.waitFor(
        async () => {
          const [row] = await db.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if (!row?.n) throw new Error("token issuance has not blocked");
        },
        { timeout: 5000, interval: 20 },
      );
    });
    expect(await pending).toBe(false);
  });

  it("is not available to the runtime role", async () => {
    const org = await seedScopedOrg(db.sql, "recovery-runtime-role");
    await db.sql`UPDATE users SET password_hash = 'kept-hash' WHERE id = ${org.admin.id}`;
    await expect(
      recoverAccount(await db.appSql(), org.admin.email, "runtime-password"),
    ).rejects.toThrow(/permission denied/i);
    const [row] = await db.sql<{ password_hash: string }[]>`
      SELECT password_hash FROM users WHERE id = ${org.admin.id}`;
    expect(row?.password_hash).toBe("kept-hash");
  });

  it("does not change anything for a missing account or invalid password", async () => {
    expect(
      await recoverAccount(
        db.sql,
        "missing@example.invalid",
        "new-password-123",
      ),
    ).toBe(false);
    await expect(
      recoverAccount(db.sql, "recover@example.invalid", "short"),
    ).rejects.toThrow();
    const rows = await db.sql<
      { password_hash: string }[]
    >`SELECT password_hash FROM users WHERE email = 'recover@example.invalid'`;
    expect(
      await verifyPassword("new-password-123", rows[0]?.password_hash ?? null),
    ).toBe(true);
  });
});
