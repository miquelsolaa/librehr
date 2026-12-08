import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { hashBearerToken } from "../src/crypto/token-hash.js";

// TEN-1 (D-10): librehr_app has no direct privilege on sessions. Sessions are
// read and written only through the librehr_auth_* functions (0019 onward,
// 0057). Runs as the restricted runtime role, like the API.
describe("sessions are reached only through functions (TEN-1)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const user = "d5000000-0000-0000-0000-0000000000a1";
  const org = "d5000000-0000-0000-0000-00000000000a";

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, 'Session Access', 'session-access')`;
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${user}, 'session-access@example.invalid', 'Session Access')`;
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("refuses direct SELECT, INSERT, UPDATE and DELETE on sessions", async () => {
    const app = db.appSql;
    await expect(app`SELECT id FROM sessions`).rejects.toThrow(
      /permission denied for table sessions/,
    );
    await expect(
      app`INSERT INTO sessions (user_id, token, expires_at)
        VALUES (${user}, ${randomBytes(8).toString("hex")}, now() + interval '1 day')`,
    ).rejects.toThrow(/permission denied for table sessions/);
    await expect(
      app`UPDATE sessions SET auth_method = 'sso'`,
    ).rejects.toThrow(/permission denied for table sessions/);
    await expect(app`DELETE FROM sessions`).rejects.toThrow(
      /permission denied for table sessions/,
    );
  });

  it("creates, checks and revokes sessions through the functions", async () => {
    const app = db.appSql;
    const token = randomBytes(32).toString("hex");
    const hash = hashBearerToken(token);
    const expiresAt = new Date(Date.now() + 60_000);

    const [created] = await app<{ created: number }[]>`
      SELECT public.librehr_auth_create_session(
        ${user}::uuid, 'session-access@example.invalid', NULL::text, ${hash},
        ${expiresAt}::timestamptz, ${org}::uuid, 'sso', NULL::text) AS created`;
    expect(created?.created).toBe(1);

    const [live] = await app<{ live: boolean }[]>`
      SELECT public.librehr_auth_session_is_live(${user}::uuid, ${hash}::text) AS live`;
    expect(live?.live).toBe(true);

    // A password session needs the matching email and password hash; the
    // user has none here, so the call is refused and nothing is written.
    const [refused] = await app<{ created: number }[]>`
      SELECT public.librehr_auth_create_session(
        ${user}::uuid, 'session-access@example.invalid', NULL::text, ${hash + "x"},
        ${expiresAt}::timestamptz, ${org}::uuid, 'password', NULL::text) AS created`;
    expect(refused?.created).toBe(0);

    const [kept] = await app<{ n: number }[]>`
      SELECT public.librehr_auth_revoke_user_sessions(${user}::uuid, ${hash}::text) AS n`;
    expect(kept?.n).toBe(0);

    const [deleted] = await app<{ n: number }[]>`
      SELECT public.librehr_auth_delete_session(${hash}::text) AS n`;
    expect(deleted?.n).toBe(1);

    const [gone] = await app<{ live: boolean }[]>`
      SELECT public.librehr_auth_session_is_live(${user}::uuid, ${hash}::text) AS live`;
    expect(gone?.live).toBe(false);
  });

  it("revokes organization sessions only inside that organization", async () => {
    await expect(
      db.appSql`SELECT public.librehr_auth_revoke_organization_sessions(${user}::uuid, ${org}::uuid)`,
    ).rejects.toThrow(/organization context required/);
  });

  it("refuses direct access to the reset and verification token tables", async () => {
    const app = db.appSql;
    for (const table of ["password_reset_tokens", "email_verification_tokens"]) {
      await expect(app.unsafe(`SELECT id FROM ${table}`)).rejects.toThrow(
        new RegExp(`permission denied for table ${table}`),
      );
      await expect(app.unsafe(`DELETE FROM ${table}`)).rejects.toThrow(
        new RegExp(`permission denied for table ${table}`),
      );
    }
  });

  it("issues, spends and sweeps reset links through the functions", async () => {
    const app = db.appSql;
    const token = randomBytes(32).toString("base64url");
    const hash = hashBearerToken(token);
    // Unverified accounts get no reset link (AUTH-001).
    const [none] = await app<{ userId: string | null }[]>`
      SELECT public.librehr_auth_issue_password_reset(
        ${user}::uuid, 'session-access@example.invalid', 'x', ${hash}::text, 3) AS "userId"`;
    expect(none?.userId).toBeNull();

    await db.adminSql`UPDATE users SET password_hash = 'x', email_verified = true
      WHERE id = ${user}`;
    const [issued] = await app<{ userId: string | null }[]>`
      SELECT public.librehr_auth_issue_password_reset(
        ${user}::uuid, 'session-access@example.invalid', 'x', ${hash}::text, 3) AS "userId"`;
    expect(issued?.userId).toBe(user);

    // Recovery sets the password, ends sessions and spends open links.
    const [recovered] = await app<{ userId: string | null }[]>`
      SELECT public.librehr_auth_recover_account(
        'session-access@example.invalid', 'recovered-hash') AS "userId"`;
    expect(recovered?.userId).toBe(user);
    const [left] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM password_reset_tokens
      WHERE user_id = ${user} AND used_at IS NULL`;
    expect(left?.n).toBe(0);

    const [swept] = await app<{ deleted: number }[]>`
      SELECT public.librehr_sweep_password_reset_tokens(1) AS deleted`;
    expect(swept?.deleted).toBe(0);
  });
});
