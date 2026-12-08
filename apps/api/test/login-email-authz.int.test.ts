import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { hashBearerToken, TokenRepository, withTenant } from "@librehr/db";
import { generateTotpCode, generateTotpSecret } from "@librehr/core";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword } from "../src/lib/password.js";
import type { MailMessage } from "../src/ports/mail.js";
import { expectNoLeak } from "./support/authz-matrix.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

const password = "sample-login-email-password";
const appUrl = "https://hr.example.invalid";
const sessionSecret = "sample-session-signing-key-with-at-least-32-characters";

let base: TestDatabase;
let db: RoleSeparatedDatabase;
let app: ReturnType<typeof createApp>;
let auth: BetterAuthAdapter;
let passwordHash: string;
const mail: MailMessage[] = [];

beforeAll(async () => {
  const database = await getTestDatabase();
  if (!database) throw new Error("Docker is required");
  base = database;
  db = await createRoleSeparatedDatabase(base);
  await runMigrations(db.ownerConnectionString);
  auth = new BetterAuthAdapter(db.appSql);
  app = createApp({
    sql: db.appSql,
    authPort: auth,
    sessionSecret,
    rateLimitStore: isolatedRateLimitStore(db.appSql),
    config: { appUrl },
    mailPort: {
      async sendMail(message) {
        mail.push(message);
      },
    },
  });
  passwordHash = await hashPassword(password);
}, 60_000);

afterAll(async () => {
  if (db) await db.close();
  if (base) await base.close();
});

async function account({ localPassword = true, multipleOrgs = false } = {}) {
  const id = crypto.randomUUID();
  const email = `${id}@example.invalid`;
  const name = "Sample account";
  await db.adminSql`INSERT INTO users (id, email, name, password_hash, email_verified)
    VALUES (${id}, ${email}, ${name}, ${localPassword ? passwordHash : null}, true)`;
  const orgIds = Array.from({ length: multipleOrgs ? 2 : 1 }, () =>
    crypto.randomUUID(),
  );
  for (const organizationId of orgIds) {
    await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${organizationId}, 'Sample organization', ${organizationId}, 'Europe/Madrid')`;
    await withTenant(db.adminSql, { organizationId }, async (tx) => {
      await tx`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${organizationId}, ${id}, 'employee')`;
      await tx`INSERT INTO employees (organization_id, user_id, first_name, last_name, email)
        VALUES (${organizationId}, ${id}, 'Sample', 'Employee', ${email})`;
    });
  }
  const organizationId = orgIds[0]!;
  const verified = localPassword
    ? await auth.verifyCredentials(email, password)
    : { id, email, name };
  if (!verified)
    throw new Error("Expected fixture credentials to authenticate");
  const session = await auth.createSession(
    { ...verified, organizationId },
    { authMethod: localPassword ? "password" : "sso" },
  );
  if (!session) throw new Error("Expected an interactive session");
  return { id, email, name, organizationId, orgIds, session: session.token };
}

const post = (path: string, body: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const start = (
  session: string | undefined,
  newEmail: string,
  currentPassword = password,
) => post("/v1/me/email", { newEmail, currentPassword, locale: "en" }, session);
const confirm = (session: string | undefined, token: string) =>
  post("/v1/me/email/confirm", { token }, session);

async function issue(session: string, newEmail: string) {
  const after = mail.length;
  expect((await start(session, newEmail)).status).toBe(202);
  return vi.waitFor(() => {
    const confirmation = mail
      .slice(after)
      .find((message) => message.to === newEmail);
    const token = /#token=([\w-]+)/.exec(confirmation?.text ?? "")?.[1];
    if (!token) throw new Error("Expected a confirmation email");
    return token;
  });
}

const addresses = (userId: string) =>
  db.adminSql<{ email: string; emailVerified: boolean }[]>`
    SELECT email, email_verified AS "emailVerified" FROM users WHERE id = ${userId}`;

describe("POST /v1/me/email", () => {
  it("requires a real session and current password, rejects PATs and validates input", async () => {
    const user = await account();
    const destination = "candidate@example.invalid";
    expect((await start(undefined, destination)).status).toBe(401);
    expect((await start(user.session, "invalid")).status).toBe(422);
    expect(
      (await start(user.session, destination, "wrong-password")).status,
    ).toBe(401);

    const repo = new TokenRepository();
    const { plainToken } = await withTenant(
      db.appSql,
      { organizationId: user.organizationId, userId: user.id },
      (tx) =>
        repo.createToken(tx, {
          userId: user.id,
          name: "test token",
          scopes: ["admin"],
        }),
    );
    expect((await start(plainToken, destination)).status).toBe(403);
    expect((await confirm(plainToken, "a".repeat(43))).status).toBe(403);
    expect(mail.find((message) => message.to === destination)).toBeUndefined();
  });

  it("denies direct token table access to runtime roles", async () => {
    await expect(
      db.appSql`SELECT new_email FROM login_email_change_tokens`,
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      db.workerSql`SELECT new_email FROM login_email_change_tokens`,
    ).rejects.toMatchObject({ code: "42501" });
    await expect(db.workerSql`SELECT librehr_auth_confirm_login_email_change(
      ${crypto.randomUUID()}::uuid, 'fake', 'fake') AS outcome`).resolves.toEqual(
      [{ outcome: "invalid" }],
    );
  });

  it("refuses a session for an account with no local password", async () => {
    const user = await account({ localPassword: false });
    expect(
      (await start(user.session, "sso-candidate@example.invalid")).status,
    ).toBe(403);
  });

  it("caps links per account in the database even when requests are accepted by the HTTP limiter", async () => {
    const user = await account();
    const first = await issue(user.session, "first-capped@example.invalid");
    await issue(user.session, "second-capped@example.invalid");
    expect((await confirm(user.session, first)).status).toBe(404);
    await issue(user.session, "third-capped@example.invalid");
    const refused = await start(user.session, "fourth-capped@example.invalid");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    expect(
      mail.find((message) => message.to === "fourth-capped@example.invalid"),
    ).toBeUndefined();
  });

  it("a start from another tenant's account never changes this account", async () => {
    const user = await account();
    const other = await account();
    const destination = "foreign-start@example.invalid";
    const before = await addresses(user.id);
    const after = mail.length;
    expect((await start(other.session, destination)).status).toBe(202);
    await vi.waitFor(() => {
      expect(mail.slice(after).map((m) => m.to)).toContain(destination);
    });
    expect(await addresses(user.id)).toEqual(before);
    expect(
      await db.adminSql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM login_email_change_tokens
        WHERE user_id = ${user.id}`,
    ).toEqual([{ n: 0 }]);
    expect(await auth.getSession(user.session)).not.toBeNull();
  });
});

describe("POST /v1/me/email/confirm", () => {
  it("requires the same account and only then swaps the login, revokes credentials and audits the memberships", async () => {
    const user = await account({ multipleOrgs: true });
    const other = await account();
    const destination = "changed-login@example.invalid";
    const token = await issue(user.session, destination);
    const notice = await vi.waitFor(() => {
      const row = mail.find((message) => message.to === user.email);
      if (!row) throw new Error("Expected notice to old address");
      return row;
    });
    expect(notice.text).not.toContain(token);
    expect(notice.html).not.toContain("<a");
    expect(await addresses(user.id)).toEqual([
      { email: user.email, emailVerified: true },
    ]);
    expect(await auth.getSession(user.session)).not.toBeNull();

    expect((await confirm(undefined, token)).status).toBe(401);
    const foreign = await confirm(other.session, token);
    expect(foreign.status).toBe(404);
    expectNoLeak(await foreign.text(), [
      user.id,
      user.email,
      destination,
      ...user.orgIds,
    ]);

    const verified = await auth.verifyCredentials(user.email, password);
    if (!verified)
      throw new Error("Expected fixture credentials to authenticate");
    const second = await auth.createSession(verified);
    if (!second) throw new Error("Expected another session");
    const repo = new TokenRepository();
    const pats = await Promise.all(
      user.orgIds.map((organizationId) =>
        withTenant(db.appSql, { organizationId, userId: user.id }, (tx) =>
          repo.createToken(tx, {
            userId: user.id,
            name: "other token",
            scopes: ["read"],
          }),
        ),
      ),
    );
    const previousResetToken = crypto.randomBytes(32).toString("base64url");
    await db.adminSql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
      VALUES (${user.id}, ${hashBearerToken(previousResetToken)}, now() + interval '1 hour')`;

    const accepted = await confirm(user.session, token);
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await addresses(user.id)).toEqual([
      { email: destination, emailVerified: true },
    ]);
    expect(await auth.getSession(user.session)).toBeNull();
    expect(await auth.getSession(second.token)).toBeNull();
    const audit =
      await db.adminSql`SELECT organization_id, actor_id, resource_id, metadata FROM audit_log
      WHERE action = 'auth.email_changed' AND resource_id = ${user.id}`;
    expect(audit).toHaveLength(2);
    for (const organizationId of user.orgIds) {
      expect(audit).toContainEqual({
        organization_id: organizationId,
        actor_id: user.id,
        resource_id: user.id,
        metadata: {},
      });
    }
    const employees =
      await db.adminSql`SELECT email FROM employees WHERE user_id = ${user.id}`;
    expect(employees).toEqual([{ email: user.email }, { email: user.email }]);
    for (const pat of pats) {
      expect(
        (
          await app.request("/v1/me", {
            headers: { Authorization: `Bearer ${pat.plainToken}` },
          })
        ).status,
      ).toBe(401);
    }
    expect(
      (
        await post("/v1/auth/password-reset/confirm", {
          token: previousResetToken,
          password: "unexpected-reset-password",
        })
      ).status,
    ).toBe(400);
    expect(await auth.verifyCredentials(user.email, password)).toBeNull();
    const signedIn = await auth.verifyCredentials(destination, password);
    expect(signedIn?.id).toBe(user.id);
    const newSession = signedIn && (await auth.createSession(signedIn));
    if (!newSession) throw new Error("Expected a new session");
    expect((await confirm(newSession.token, token)).status).toBe(404);
  });

  it("rejects expired links and links issued before a credential change", async () => {
    const user = await account();
    expect((await confirm(user.session, "invalid")).status).toBe(422);
    const expired = await issue(user.session, "expired-login@example.invalid");
    await db.adminSql`UPDATE login_email_change_tokens SET expires_at = now() - interval '1 minute'
      WHERE token_hash = ${hashBearerToken(expired)}`;
    expect((await confirm(user.session, expired)).status).toBe(404);
    const stale = await issue(user.session, "stale-login@example.invalid");
    await db.adminSql`UPDATE users SET password_hash = ${await hashPassword("test-new-password")} WHERE id = ${user.id}`;
    expect((await confirm(user.session, stale)).status).toBe(404);
    expect(await addresses(user.id)).toEqual([
      { email: user.email, emailVerified: true },
    ]);
  });

  it("preserves linked SSO subjects and break-glass eligibility", async () => {
    const user = await account();
    const issuer = "https://idp.example.invalid";
    const subject = "stable-subject";
    const [{ id: configurationId } = { id: "" }] = await db.adminSql<
      { id: string }[]
    >`
      INSERT INTO sso_configurations
        (organization_id, provider, client_id, client_secret, issuer_url, enabled, enforce_sso, allowed_domains)
      VALUES (${user.organizationId}, 'generic_oidc', 'sample-client', 'sample-stored-secret',
        ${issuer}, true, true, '["example.invalid"]'::jsonb) RETURNING id`;
    await withTenant(
      db.adminSql,
      { organizationId: user.organizationId },
      async (tx) => {
        await tx`UPDATE memberships SET role = 'admin' WHERE user_id = ${user.id}`;
        await tx`INSERT INTO sso_identities (organization_id, user_id, issuer, subject)
        VALUES (${user.organizationId}, ${user.id}, ${issuer}, ${subject})`;
      },
    );
    await db.adminSql`UPDATE users SET two_factor_enabled = true, two_factor_secret = 'JBSWY3DPEHPK3PXP' WHERE id = ${user.id}`;
    const enforced = new BetterAuthAdapter(db.appSql, { ssoEnforcement: true });
    expect((await enforced.getSession(user.session))?.user.role).toBe("admin");

    const destination = "new-break-glass@example.invalid";
    expect(
      (await confirm(user.session, await issue(user.session, destination)))
        .status,
    ).toBe(200);
    expect(await enforced.getSession(user.session)).toBeNull();

    const stateHash = hashBearerToken(crypto.randomUUID());
    await db.adminSql`INSERT INTO sso_login_requests
      (state_hash, organization_id, sso_configuration_id, issuer_url, client_id,
       nonce, code_verifier, locale, expires_at, consumed_at)
      VALUES (${stateHash}, ${user.organizationId}, ${configurationId}, ${issuer}, 'sample-client',
        'test-nonce', 'test-verifier', 'en', now() + interval '10 minutes', now())`;
    // The provider still asserts the old email, but its linked subject is authoritative.
    const linked = await db.appSql`SELECT * FROM librehr_auth_sso_resolve_user(
      ${stateHash}, ${issuer}, ${subject}, ${user.email})`;
    expect(linked).toEqual([
      { outcome: "ok", user_id: user.id, organization_id: user.organizationId },
    ]);

    const subjectForPassword = await enforced.verifyCredentials(
      destination,
      password,
    );
    expect(subjectForPassword?.twoFactorEnabled).toBe(true);
    if (!subjectForPassword)
      throw new Error("Expected the updated login to authenticate");
    const [factor] = await db.adminSql<{ secret: string }[]>`
      SELECT two_factor_secret AS secret FROM users WHERE id = ${user.id}`;
    if (!factor?.secret) throw new Error("Missing verified factor fixture");
    const breakGlass = await enforced.createSession(subjectForPassword, {
      verifiedTwoFactorSecret: factor.secret,
    });
    expect(breakGlass).toMatchObject({
      authMethod: "password",
      breakGlass: true,
      user: { id: user.id },
    });
  });

  async function raceConfirmation<T>(
    user: Awaited<ReturnType<typeof account>>,
    token: string,
    startIssuance: () => T | Promise<T>,
  ): Promise<T> {
    let issuance: Promise<T> | undefined;
    // The app-role transaction has performed the confirmation but still
    // holds the account lock. The competing request sees pre-commit auth.
    await db.appSql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      const [result] = await tx`
        SELECT librehr_auth_confirm_login_email_change(
          ${user.id}::uuid, ${hashBearerToken(user.session)}, ${hashBearerToken(token)}
        ) AS outcome`;
      expect(result?.["outcome"]).toBe("confirmed");
      issuance = Promise.resolve(startIssuance());
      await vi.waitFor(
        async () => {
          const [blocked] = await db.adminSql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          expect(blocked?.count).toBeGreaterThan(0);
        },
        { timeout: 5000, interval: 20 },
      );
    });
    if (!issuance) throw new Error("Missing overlapping credential request");
    return issuance;
  }

  it("refuses a password session verified before the email changed", async () => {
    const user = await account();
    const verified = await auth.verifyCredentials(user.email, password);
    if (!verified) throw new Error("Missing verified login");
    const token = await issue(user.session, "stale-session@example.invalid");

    expect(
      await raceConfirmation(user, token, () => auth.createSession(verified)),
    ).toBeNull();
    expect(
      await db.adminSql`SELECT id FROM sessions WHERE user_id = ${user.id}`,
    ).toEqual([]);
  });

  it("refuses a PAT request that passed authentication before confirmation revoked its session", async () => {
    const user = await account();
    const token = await issue(user.session, "stale-pat@example.invalid");

    const result = await raceConfirmation(user, token, () =>
      post(
        "/v1/tokens",
        { name: "stale token", scopes: ["read"] },
        user.session,
      ),
    );
    expect(result.status).toBe(401);
    expect(
      await db.adminSql`SELECT id FROM personal_access_tokens WHERE user_id = ${user.id}`,
    ).toEqual([]);
  });

  it("refuses a pending password 2FA challenge after the verified login address changes", async () => {
    const user = await account();
    const totpSecret = generateTotpSecret();
    await db.adminSql`UPDATE users SET two_factor_enabled = true, two_factor_secret = ${totpSecret}
      WHERE id = ${user.id}`;
    const firstFactor = await post("/v1/auth/sign-in", {
      email: user.email,
      password,
    });
    expect(firstFactor.status).toBe(200);
    const { challengeToken } = (await firstFactor.json()) as {
      challengeToken: string;
    };
    const payload = challengeToken.split(".")[0];
    expect(
      Buffer.from(payload ?? "", "base64url").toString("utf8"),
    ).not.toContain(user.email);
    const token = await issue(user.session, "stale-challenge@example.invalid");
    expect((await confirm(user.session, token)).status).toBe(200);
    const verified = await post("/v1/auth/2fa/verify", {
      challengeToken,
      code: generateTotpCode(totpSecret),
    });
    expect(verified.status).toBe(401);
    expect(await verified.json()).toMatchObject({ code: "EXPIRED_CHALLENGE" });
    expect(
      await db.adminSql`SELECT id FROM sessions WHERE user_id = ${user.id}`,
    ).toEqual([]);
  });

  it("refuses a normalized address already held by a legacy mixed-case login", async () => {
    const user = await account();
    const legacy = await account();
    await db.adminSql`UPDATE users SET email = 'Legacy@Example.Invalid' WHERE id = ${legacy.id}`;

    const token = await issue(user.session, "legacy@example.invalid");
    expect((await confirm(user.session, token)).status).toBe(409);
    expect(await addresses(user.id)).toEqual([
      { email: user.email, emailVerified: true },
    ]);
  });

  it("handles two accounts racing for the same address without revoking the loser", async () => {
    const a = await account();
    const b = await account();
    const destination = "contended-login@example.invalid";
    const aToken = await issue(a.session, destination);
    const bToken = await issue(b.session, destination);
    const results = await Promise.all([
      confirm(a.session, aToken),
      confirm(b.session, bToken),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const loser = results[0]?.status === 409 ? a : b;
    expect(await addresses(loser.id)).toEqual([
      { email: loser.email, emailVerified: true },
    ]);
    expect(await auth.getSession(loser.session)).not.toBeNull();
  });
});
