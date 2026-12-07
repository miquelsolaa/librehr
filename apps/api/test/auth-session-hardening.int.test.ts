import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import {
  IdentityRepository,
  TokenRepository,
  hashBearerToken,
  withTenant,
} from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import {
  generateTotpCode,
  generateTotpSecret,
  hashRecoveryCode,
} from "@librehr/core";
import type { ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword } from "../src/lib/password.js";

// AUTH-001/002/003, EMP-007: cookie-only sessions, CSRF, 2FA lifecycle,
// encrypted TOTP secrets, rate limiting and access revocation at termination,
// against the restricted runtime role.
describe("auth and session hardening", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;

  const org = "a9000000-0000-0000-0000-00000000000a";
  const dept = "a9000000-0000-0000-0000-0000000000d1";
  const admin = "c9000000-0000-0000-0000-000000000001";
  const leaver = "c9000000-0000-0000-0000-000000000002";
  const futureLeaver = "c9000000-0000-0000-0000-000000000003";
  const twoFactor = "c9000000-0000-0000-0000-000000000004";
  const legacy = "c9000000-0000-0000-0000-000000000005";
  const setupUser = "c9000000-0000-0000-0000-000000000006";
  const leaverEmployee = "e9000000-0000-0000-0000-000000000002";
  const futureEmployee = "e9000000-0000-0000-0000-000000000003";
  const password = "hardening-password";
  const sessionSecret = "a-secure-test-secret-with-at-least-32-characters";
  const legacySecret = generateTotpSecret();
  const bruteUser = "c9000000-0000-0000-0000-000000000007";
  const bruteSecret = generateTotpSecret();
  const burnUser = "c9000000-0000-0000-0000-000000000008";
  // A code in the pre-#35 32-bit format: stored codes like it keep working.
  const burnCode = "a1b2-c3d4";
  const raceUser = "c9000000-0000-0000-0000-000000000009";
  const raceSecret = generateTotpSecret();
  /** A valid code for the next 30-second step (accepted with +1 drift). */
  const nextStepCode = (secret: string) =>
    generateTotpCode(secret, Date.now() + 30_000);

  const emailOf = (id: string) => `${id.slice(-1)}-hardening@example.invalid`;

  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
    target = app,
  ) =>
    target.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const cookieOf = (res: Response): string => {
    const match = /librehr_session=([^;]+)/.exec(
      res.headers.get("set-cookie") ?? "",
    );
    if (!match?.[1]) throw new Error("no session cookie");
    return match[1];
  };
  const withCookie = (token: string) => ({
    Cookie: `librehr_session=${token}`,
  });
  const me = (token: string) =>
    app.request("/v1/me", { headers: withCookie(token) });
  const signIn = async (userId: string, extra: Record<string, string> = {}) => {
    const res = await post(
      "/v1/auth/sign-in",
      { email: emailOf(userId), password, ...extra },
      { "X-Forwarded-For": crypto.randomUUID() },
    );
    return res;
  };
  const storedSecret = async (userId: string) => {
    const [row] = await db.adminSql<{ secret: string | null }[]>`
      SELECT two_factor_secret AS secret FROM users WHERE id = ${userId}`;
    return row?.secret ?? null;
  };
  const localDate = async (offsetDays: number) => {
    const [row] = await db.adminSql<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Europe/Madrid')::date + ${offsetDays}::int)::text AS d`;
    return row!.d;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for auth tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);

    const sql = db.adminSql;
    await sql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, 'Hardening', 'hardening', 'Europe/Madrid')`;
    // ORG-007: invitations name the invitee's primary department.
    await sql`INSERT INTO departments (id, organization_id, name)
      VALUES (${dept}, ${org}, 'Hardening')`;
    const hash = await hashPassword(password);
    for (const id of [
      admin,
      leaver,
      futureLeaver,
      twoFactor,
      legacy,
      setupUser,
      bruteUser,
      burnUser,
      raceUser,
    ]) {
      await sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${emailOf(id)}, 'Test User', ${hash})`;
    }
    await sql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = ${legacySecret} WHERE id = ${legacy}`;
    await sql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = ${bruteSecret} WHERE id = ${bruteUser}`;
    await sql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = ${raceSecret} WHERE id = ${raceUser}`;
    await sql`UPDATE users SET two_factor_enabled = true,
      two_factor_secret = ${generateTotpSecret()},
      two_factor_recovery_codes = ${sql.json([hashRecoveryCode(burnCode)])}
      WHERE id = ${burnUser}`;
    await withTenant(sql, { organizationId: org }, async (tx) => {
      for (const [id, role] of [
        [admin, "admin"],
        [leaver, "employee"],
        [futureLeaver, "employee"],
        [twoFactor, "employee"],
        [legacy, "employee"],
        [setupUser, "employee"],
        [bruteUser, "employee"],
        [burnUser, "employee"],
        [raceUser, "employee"],
      ] as const) {
        await tx`INSERT INTO memberships (organization_id, user_id, role)
          VALUES (${org}, ${id}, ${role})`;
      }
      await tx`INSERT INTO employees (id, organization_id, user_id, first_name, last_name, email) VALUES
        (${leaverEmployee}, ${org}, ${leaver}, 'Lea', 'Ver', 'lea@example.invalid'),
        (${futureEmployee}, ${org}, ${futureLeaver}, 'Fu', 'Ture', 'fu@example.invalid')`;
    });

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

  describe("session cookie", () => {
    it("sets an httpOnly SameSite=Lax cookie and keeps the token out of the body", async () => {
      const res = await signIn(admin);
      expect(res.status).toBe(200);
      const cookie = res.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/librehr_session=[0-9a-f]{64}/);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Lax/i);
      expect(cookie).toMatch(/Path=\//);
      const maxAge = Number(/Max-Age=(\d+)/.exec(cookie)?.[1]);
      expect(maxAge).toBeGreaterThan(7 * 24 * 3600 - 60);
      expect(maxAge).toBeLessThanOrEqual(7 * 24 * 3600);
      expect(cookie).not.toMatch(/Secure/i);

      const body = (await res.json()) as Record<string, unknown>;
      expect(body).not.toHaveProperty("token");
      expect(JSON.stringify(body)).not.toContain(cookieOf(res));

      expect((await me(cookieOf(res))).status).toBe(200);
    });

    it("marks the cookie Secure in production", async () => {
      const prod = createApp({
        sql: db.appSql,
        rateLimitStore: isolatedRateLimitStore(db.appSql),
        authPort: new BetterAuthAdapter(db.appSql),
        sessionSecret,
        nodeEnv: "production",
      });
      const res = await post(
        "/v1/auth/sign-in",
        { email: emailOf(admin), password },
        {},
        prod,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toMatch(/;\s*Secure/i);
    });

    it("signs out by revoking the cookie session server-side and clearing the cookie", async () => {
      const token = cookieOf(await signIn(admin));
      const res = await post("/v1/auth/sign-out", {}, withCookie(token));
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toMatch(
        /librehr_session=;.*Max-Age=0/i,
      );
      expect((await me(token)).status).toBe(401);
      const [row] = await db.adminSql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM sessions WHERE token = ${hashBearerToken(token)}`;
      expect(row?.n).toBe(0);
    });

    it("stores only the SHA-256 of the session token, never the token itself", async () => {
      const token = cookieOf(await signIn(admin));
      const rows = await db.adminSql<{ raw: number; hashed: number }[]>`
        SELECT count(*) FILTER (WHERE token = ${token})::int AS raw,
               count(*) FILTER (WHERE token = ${hashBearerToken(token)})::int AS hashed
        FROM sessions`;
      expect(rows[0]).toEqual({ raw: 0, hashed: 1 });
      // A leaked stored value is not a usable session.
      expect((await me(hashBearerToken(token))).status).toBe(401);
      expect((await me(token)).status).toBe(200);
    });

    it("emails the only copy of an invitation token and stores its hash (AUTH-005)", async () => {
      const sent: string[] = [];
      const mailing = createApp({
        sql: db.appSql,
        rateLimitStore: isolatedRateLimitStore(db.appSql),
        authPort: new BetterAuthAdapter(db.appSql),
        sessionSecret,
        config: { appUrl: "https://hr.example.invalid" },
        mailPort: {
          async sendMail(message) {
            sent.push(message.html);
          },
        },
      });
      const session = cookieOf(await signIn(admin));
      const res = await post(
        "/v1/invitations",
        { email: "hashed-invite@example.invalid", departmentId: dept },
        { ...withCookie(session), Origin: "http://localhost:3000" },
        mailing,
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      expect(body).not.toHaveProperty("token");

      // An absolute link in the organization's default locale (ca), so it
      // opens from a mail client.
      const emailed =
        /href="https:\/\/hr\.example\.invalid\/ca\/invite\/([0-9a-f]{64})"/.exec(
          sent[0] ?? "",
        )?.[1];
      if (!emailed) throw new Error("no absolute invitation link in the email");
      const stored = await withTenant(
        db.adminSql,
        { organizationId: org },
        (tx) =>
          tx<{ token: string }[]>`
            SELECT token FROM invitations WHERE id = ${body.id}`,
      );
      expect(stored[0]?.token).toBe(hashBearerToken(emailed));
      expect((await mailing.request(`/v1/invitations/${emailed}`)).status).toBe(
        200,
      );
    });
  });

  it("creates the invitation but sends no email without APP_URL (AUTH-005)", async () => {
    const sent: string[] = [];
    const noAppUrl = createApp({
      sql: db.appSql,
      authPort: new BetterAuthAdapter(db.appSql),
      sessionSecret,
      mailPort: {
        async sendMail(message) {
          sent.push(message.html);
        },
      },
    });
    const session = cookieOf(await signIn(admin));
    const res = await post(
      "/v1/invitations",
      { email: "no-app-url@example.invalid", departmentId: dept },
      { ...withCookie(session), Origin: "http://localhost:3000" },
      noAppUrl,
    );
    expect(res.status).toBe(201);
    expect(sent).toEqual([]);
  });

  describe("CSRF", () => {
    it("rejects a cross-origin POST carrying the session cookie", async () => {
      const token = cookieOf(await signIn(admin));
      const evil = await post(
        "/v1/auth/sign-out",
        {},
        { ...withCookie(token), Origin: "https://evil.example" },
      );
      expect(evil.status).toBe(403);
      expect(((await evil.json()) as ProblemDetails).code).toBe(
        "CSRF_REJECTED",
      );

      const crossSite = await post(
        "/v1/auth/sign-out",
        {},
        { ...withCookie(token), "Sec-Fetch-Site": "cross-site" },
      );
      expect(crossSite.status).toBe(403);

      // The session survived both attempts.
      expect((await me(token)).status).toBe(200);

      const fromApp = await post(
        "/v1/auth/sign-out",
        {},
        { ...withCookie(token), Origin: "http://localhost:3000" },
      );
      expect(fromApp.status).toBe(200);
      expect((await me(token)).status).toBe(401);
    });
  });

  describe("two-factor authentication", () => {
    let token: string;
    let secret: string;

    const setupFor = async (sessionToken: string) => {
      const res = await post(
        "/v1/auth/2fa/setup",
        {},
        withCookie(sessionToken),
      );
      expect(res.status).toBe(200);
      return (await res.json()) as { secret: string; recoveryCodes: string[] };
    };

    it("rejects a client-supplied secret or recovery codes on enable", async () => {
      const setupToken = cookieOf(await signIn(setupUser));
      await setupFor(setupToken);
      const chosen = generateTotpSecret();
      const res = await post(
        "/v1/auth/2fa/enable",
        {
          secret: chosen,
          code: generateTotpCode(chosen),
          recoveryCodes: ["aaaa-aaaa"],
        },
        withCookie(setupToken),
      );
      expect(res.status).toBe(400);
      // A code for any secret but the pending one does not enable 2FA either.
      const wrong = await post(
        "/v1/auth/2fa/enable",
        { code: generateTotpCode(chosen) },
        withCookie(setupToken),
      );
      expect(wrong.status).toBe(400);
      expect(((await wrong.json()) as ProblemDetails).code).toBe(
        "INVALID_TOTP_CODE",
      );
      expect(await storedSecret(setupUser)).toBeNull();
    });

    it("refuses an expired pending setup", async () => {
      const setupToken = cookieOf(await signIn(setupUser));
      const pending = await setupFor(setupToken);
      await db.adminSql`UPDATE users
        SET two_factor_pending_expires_at = now() - interval '1 second'
        WHERE id = ${setupUser}`;
      const res = await post(
        "/v1/auth/2fa/enable",
        { code: generateTotpCode(pending.secret) },
        withCookie(setupToken),
      );
      expect(res.status).toBe(409);
      expect(((await res.json()) as ProblemDetails).code).toBe(
        "TWO_FACTOR_SETUP_EXPIRED",
      );
      expect(await storedSecret(setupUser)).toBeNull();
    });

    it("enables 2FA from the pending server-side secret, stores it encrypted and ends other sessions", async () => {
      token = cookieOf(await signIn(twoFactor));
      const otherSession = cookieOf(await signIn(twoFactor));
      const setup = await setupFor(token);
      secret = setup.secret;
      expect(setup.recoveryCodes).toHaveLength(8);
      for (const code of setup.recoveryCodes) {
        expect(code).toMatch(
          /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/,
        );
      }
      const [pendingRow] = await db.adminSql<{ pending: string | null }[]>`
        SELECT two_factor_pending_secret AS pending FROM users WHERE id = ${twoFactor}`;
      expect(pendingRow?.pending).not.toContain(secret);

      const res = await post(
        "/v1/auth/2fa/enable",
        { code: generateTotpCode(secret) },
        withCookie(token),
      );
      expect(res.status).toBe(200);

      const stored = await storedSecret(twoFactor);
      expect(stored).not.toBeNull();
      expect(stored).not.toContain(secret);
      expect(JSON.parse(stored!)).toHaveProperty("ciphertext");
      const [row] = await db.adminSql<
        { codes: string[]; pending: string | null }[]
      >`SELECT two_factor_recovery_codes AS codes,
          two_factor_pending_secret AS pending
        FROM users WHERE id = ${twoFactor}`;
      expect(row?.pending).toBeNull();
      expect(row?.codes).toHaveLength(8);
      expect(JSON.stringify(row?.codes)).not.toContain(setup.recoveryCodes[0]);

      expect((await me(token)).status).toBe(200);
      expect((await me(otherSession)).status).toBe(401);
    });

    it("refuses to set up or enable 2FA again (409) without overwriting the secret", async () => {
      const before = await storedSecret(twoFactor);
      const again = await post("/v1/auth/2fa/setup", {}, withCookie(token));
      expect(again.status).toBe(409);
      const res = await post(
        "/v1/auth/2fa/enable",
        { code: generateTotpCode(secret) },
        withCookie(token),
      );
      expect(res.status).toBe(409);
      expect(((await res.json()) as ProblemDetails).code).toBe(
        "TWO_FACTOR_ALREADY_ENABLED",
      );
      expect(await storedSecret(twoFactor)).toBe(before);
    });

    it("refuses to disable 2FA without a code or with a wrong one", async () => {
      const missing = await post("/v1/auth/2fa/disable", {}, withCookie(token));
      expect(missing.status).toBe(401);
      expect(missing.headers.get("content-type")).toContain(
        "application/problem+json",
      );

      const wrongCode =
        generateTotpCode(secret) === "000000" ? "111111" : "000000";
      const wrong = await post(
        "/v1/auth/2fa/disable",
        { code: wrongCode },
        withCookie(token),
      );
      expect(wrong.status).toBe(401);
      expect(((await wrong.json()) as ProblemDetails).code).toBe(
        "INVALID_2FA_CODE",
      );
      const [row] = await db.adminSql<{ on: boolean }[]>`
        SELECT two_factor_enabled AS on FROM users WHERE id = ${twoFactor}`;
      expect(row?.on).toBe(true);
    });

    it("disables 2FA with a valid code and audit-logs it without secrets", async () => {
      // The code that enabled 2FA is spent: its step cannot disable it.
      const replay = await post(
        "/v1/auth/2fa/disable",
        { code: generateTotpCode(secret) },
        withCookie(token),
      );
      expect(replay.status).toBe(401);

      const res = await post(
        "/v1/auth/2fa/disable",
        { code: nextStepCode(secret) },
        withCookie(token),
      );
      expect(res.status).toBe(200);
      expect(await storedSecret(twoFactor)).toBeNull();

      const entries = await withTenant(
        db.adminSql,
        { organizationId: org },
        (tx) =>
          tx<{ action: string; metadata: unknown }[]>`
          SELECT action, metadata FROM audit_log
          WHERE actor_id = ${twoFactor} AND action LIKE 'auth.2fa.%'
          ORDER BY created_at`,
      );
      expect(entries.map((e) => e.action)).toEqual([
        "auth.2fa.enable",
        "auth.2fa.disable",
      ]);
      expect(JSON.stringify(entries)).not.toContain(secret);
    });

    it("does not disable a replacement factor after verifying the old one", async () => {
      const id = "c9000000-0000-0000-0000-000000000010";
      const oldSecret = generateTotpSecret();
      const replacement = generateTotpSecret();
      const session = crypto.randomBytes(32).toString("hex");
      await db.adminSql`INSERT INTO users (id, email, name, two_factor_enabled, two_factor_secret)
        VALUES (${id}, 'race-factor@example.invalid', 'Test User', true, ${oldSecret})`;
      await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
        await tx`INSERT INTO memberships (organization_id, user_id, role)
          VALUES (${org}, ${id}, 'employee')`;
      });
      await db.adminSql`INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${id}, ${hashBearerToken(session)}, now() + interval '1 hour', ${org})`;
      // The guard runs after code verification and immediately before the
      // disable UPDATE. Replace the factor there to model another completed
      // disable/setup/enable cycle without timing-dependent sleeps.
      const guard = vi
        .spyOn(IdentityRepository.prototype, "isLastBreakGlassAdmin")
        .mockImplementationOnce(async () => {
          await db.adminSql`UPDATE users SET two_factor_enabled = true,
            two_factor_secret = ${replacement} WHERE id = ${id}`;
          return false;
        });
      try {
        const res = await post(
          "/v1/auth/2fa/disable",
          { code: generateTotpCode(oldSecret) },
          withCookie(session),
        );
        expect(res.status).toBe(401);
        expect(await storedSecret(id)).toBe(replacement);
        const [row] = await db.adminSql<{ enabled: boolean }[]>`
          SELECT two_factor_enabled AS enabled FROM users WHERE id = ${id}`;
        expect(row?.enabled).toBe(true);
        const entries = await withTenant(
          db.adminSql,
          { organizationId: org },
          (tx) => tx`SELECT id FROM audit_log
            WHERE actor_id = ${id} AND action = 'auth.2fa.disable'`,
        );
        expect(entries).toHaveLength(0);
      } finally {
        guard.mockRestore();
      }
    });

    it("disables a legacy plaintext factor after verification encrypts it", async () => {
      const id = "c9000000-0000-0000-0000-000000000011";
      const secret = generateTotpSecret();
      const session = crypto.randomBytes(32).toString("hex");
      await db.adminSql`INSERT INTO users (id, email, name, two_factor_enabled, two_factor_secret)
        VALUES (${id}, 'legacy-disable@example.invalid', 'Test User', true, ${secret})`;
      await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
        await tx`INSERT INTO memberships (organization_id, user_id, role)
          VALUES (${org}, ${id}, 'employee')`;
      });
      await db.adminSql`INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${id}, ${hashBearerToken(session)}, now() + interval '1 hour', ${org})`;
      const res = await post(
        "/v1/auth/2fa/disable",
        { code: generateTotpCode(secret) },
        withCookie(session),
      );
      expect(res.status).toBe(200);
      expect(await storedSecret(id)).toBeNull();
    });

    it("re-encrypts a legacy plaintext secret after a successful verification", async () => {
      expect(await storedSecret(legacy)).toBe(legacySecret);
      const res = await signIn(legacy, {
        twoFactorCode: generateTotpCode(legacySecret),
      });
      expect(res.status).toBe(200);
      const stored = await storedSecret(legacy);
      expect(stored).not.toBe(legacySecret);
      expect(stored).not.toContain(legacySecret);

      // Still verifies after re-encryption, with the code of a later step.
      const again = await signIn(legacy, {
        twoFactorCode: nextStepCode(legacySecret),
      });
      expect(again.status).toBe(200);
    });

    it("rejects a TOTP code replayed within its time step", async () => {
      // The step the previous test accepted, read back to avoid clock races.
      const [row] = await db.adminSql<{ step: string }[]>`
        SELECT two_factor_last_step::text AS step FROM users WHERE id = ${legacy}`;
      const lastStep = Number(row?.step);
      const codeAt = (step: number) =>
        generateTotpCode(legacySecret, step * 30_000);

      const replay = await signIn(legacy, { twoFactorCode: codeAt(lastStep) });
      expect(replay.status).toBe(401);
      expect(((await replay.json()) as ProblemDetails).code).toBe(
        "INVALID_2FA_CODE",
      );
      // Nor is an earlier step accepted after a later one.
      const earlier = await signIn(legacy, {
        twoFactorCode: codeAt(lastStep - 1),
      });
      expect(earlier.status).toBe(401);
    });

    it("locks an account's second factor after repeated failures from rotating IPs", async () => {
      // One trusted proxy hop, so every X-Forwarded-For is a distinct client
      // IP and no IP-based bucket is ever hit.
      const proxied = createApp({
        sql: db.appSql,
        rateLimitStore: isolatedRateLimitStore(db.appSql),
        authPort: new BetterAuthAdapter(db.appSql),
        sessionSecret,
        trustProxy: 1,
      });
      const fromIp = (i: number, path: string, body: unknown) =>
        post(path, body, { "X-Forwarded-For": `203.0.113.${i}` }, proxied);
      const challenge = (await (
        await fromIp(200, "/v1/auth/sign-in", {
          email: emailOf(bruteUser),
          password,
        })
      ).json()) as { challengeToken: string };
      const valid = generateTotpCode(bruteSecret);
      const wrong = valid === "000000" ? "111111" : "000000";

      const statuses: number[] = [];
      for (let i = 0; i < 10; i++) {
        const res = await fromIp(i, "/v1/auth/2fa/verify", {
          challengeToken: challenge.challengeToken,
          code: wrong,
        });
        statuses.push(res.status);
      }
      expect(statuses).toEqual(Array(10).fill(401));

      // Locked: even the right code, from a fresh IP, is refused.
      const locked = await fromIp(50, "/v1/auth/2fa/verify", {
        challengeToken: challenge.challengeToken,
        code: valid,
      });
      expect(locked.status).toBe(429);
      expect(((await locked.json()) as ProblemDetails).code).toBe(
        "TWO_FACTOR_LOCKED",
      );
      expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);

      // Sign-in carrying the second factor shares the account lockout.
      const signInLocked = await fromIp(51, "/v1/auth/sign-in", {
        email: emailOf(bruteUser),
        password,
        twoFactorCode: valid,
      });
      expect(signInLocked.status).toBe(429);
    });

    it("checks at most maxFailures concurrent guesses across two replicas (#35)", async () => {
      // Two replicas of one deployment: same store prefix, separate apps.
      const prefix = crypto.randomUUID();
      const replica = () =>
        createApp({
          sql: db.appSql,
          rateLimitStore: isolatedRateLimitStore(db.appSql, { prefix }),
          authPort: new BetterAuthAdapter(db.appSql),
          sessionSecret,
          trustProxy: 1,
        });
      const replicas = [replica(), replica()];
      const challenge = (await (
        await post(
          "/v1/auth/sign-in",
          { email: emailOf(raceUser), password },
          { "X-Forwarded-For": "203.0.113.150" },
          replicas[0],
        )
      ).json()) as { challengeToken: string };
      const valid = generateTotpCode(raceSecret);
      const wrong = valid === "000000" ? "111111" : "000000";

      const statuses = await Promise.all(
        Array.from(
          { length: 25 },
          async (_, i) =>
            (
              await post(
                "/v1/auth/2fa/verify",
                { challengeToken: challenge.challengeToken, code: wrong },
                { "X-Forwarded-For": `198.51.100.${i}` },
                replicas[i % 2],
              )
            ).status,
        ),
      );
      // The default maxFailures is 10: exactly 10 codes were checked.
      expect(statuses.filter((s) => s === 401)).toHaveLength(10);
      expect(statuses.filter((s) => s === 429)).toHaveLength(15);
    });

    it("burns a recovery code once under concurrent use", async () => {
      const results = await Promise.all(
        [1, 2, 3].map(() => signIn(burnUser, { twoFactorCode: burnCode })),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
      const [row] = await db.adminSql<{ codes: string[] }[]>`
        SELECT two_factor_recovery_codes AS codes FROM users WHERE id = ${burnUser}`;
      expect(row?.codes).toEqual([]);
    });
  });

  describe("termination (EMP-007)", () => {
    it("revokes sessions and tokens at termination and refuses new sign-ins", async () => {
      const token = cookieOf(await signIn(leaver));
      const pat = await withTenant(
        db.adminSql,
        { organizationId: org, userId: leaver },
        (tx) =>
          new TokenRepository().createToken(tx, {
            userId: leaver,
            name: "ci",
            scopes: ["employees:read"],
          }),
      );
      expect((await me(token)).status).toBe(200);

      const adminToken = cookieOf(await signIn(admin));
      const res = await post(
        `/v1/employees/${leaverEmployee}/terminate`,
        { terminationDate: await localDate(0), terminationReason: "other" },
        withCookie(adminToken),
      );
      expect(res.status).toBe(200);

      expect((await me(token)).status).toBe(401);
      const patRes = await app.request("/v1/me", {
        headers: { Authorization: `Bearer ${pat.plainToken}` },
      });
      expect(patRes.status).toBe(401);
      const [left] = await db.adminSql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM sessions WHERE user_id = ${leaver}`;
      expect(left?.n).toBe(0);

      const again = await signIn(leaver);
      expect(again.status).toBe(401);
      expect(again.headers.get("set-cookie")).toBeNull();
    });

    it("enforces a future-dated termination once its date arrives", async () => {
      const token = cookieOf(await signIn(futureLeaver));
      const adminToken = cookieOf(await signIn(admin));
      const res = await post(
        `/v1/employees/${futureEmployee}/terminate`,
        { terminationDate: await localDate(1), terminationReason: "other" },
        withCookie(adminToken),
      );
      expect(res.status).toBe(200);
      // Not yet effective: access continues until the date.
      expect((await me(token)).status).toBe(200);

      // The date arrives (simulated by moving it into the past).
      const yesterday = await localDate(-1);
      await withTenant(
        db.adminSql,
        { organizationId: org },
        (tx) =>
          tx`UPDATE employees SET termination_date = ${yesterday} WHERE id = ${futureEmployee}`,
      );
      expect((await me(token)).status).toBe(401);
      expect((await signIn(futureLeaver)).status).toBe(401);
    });
  });

  describe("rate limiting", () => {
    it("does not reset the sign-in limit when X-Forwarded-For is spoofed (TRUST_PROXY=0)", async () => {
      const limited = createApp({
        sql: db.appSql,
        // Fresh counters: earlier tests signed in from the same address.
        rateLimitStore: isolatedRateLimitStore(db.appSql),
        authPort: new BetterAuthAdapter(db.appSql),
        sessionSecret,
      });
      const statuses: number[] = [];
      for (let i = 0; i < 12; i++) {
        const res = await post(
          "/v1/auth/sign-in",
          { email: emailOf(admin), password: "wrong-password" },
          { "X-Forwarded-For": `198.51.100.${i}` },
          limited,
        );
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses.slice(10)).toEqual([429, 429]);
    });
  });
});
