import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { generateTotpCode } from "@librehr/core";
import { TokenRepository, hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-003: the organization's "Require 2FA" setting. While it is on, a
// member without TOTP reaches only what it takes to enrol or leave; every
// other route answers 403 TWO_FACTOR_ENROLMENT_REQUIRED. Runs on the real
// session lookup (BetterAuthAdapter) and the RLS-bound runtime role.
const CODE = "TWO_FACTOR_ENROLMENT_REQUIRED";

describe("organization 2FA enforcement (AUTH-003)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let c: ScopedOrgFixture;
  let kioskA: string;
  const tokenRepo = new TokenRepository();

  const openSession = (userId: string, orgId: string) => db.sql`
    INSERT INTO sessions (user_id, token, expires_at, organization_id)
    VALUES (${userId}, ${hashBearerToken(userId)}, now() + interval '1 hour', ${orgId})`;
  const call = (
    who: string | null,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(who ? { Authorization: `Bearer ${who}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const setTwoFactor = (userId: string, on: boolean) =>
    db.sql`UPDATE users SET two_factor_enabled = ${on} WHERE id = ${userId}`;
  const setRequired = (orgId: string, on: boolean) =>
    db.sql`UPDATE organizations SET require_two_factor = ${on} WHERE id = ${orgId}`;
  const expectEnrolmentRequired = async (res: Response) => {
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await res.json()).toMatchObject({ status: 403, code: CODE });
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "tfa-a");
    b = await seedScopedOrg(db.sql, "tfa-b");
    c = await seedScopedOrg(db.sql, "tfa-c");
    kioskA = randomUUID();
    await db.sql`
      INSERT INTO users (id, email, name)
      VALUES (${kioskA}, ${`kiosk-${kioskA.slice(0, 8)}@fixture.invalid`}, 'Fixture kiosk')`;
    await db.sql`
      INSERT INTO memberships (organization_id, user_id, role, access_expires_at)
      VALUES (${a.orgId}, ${kioskA}, 'kiosk', now() + interval '30 days')`;
    for (const p of [a.admin, a.manager, a.report, a.peer, a.auditor]) {
      await openSession(p.id, a.orgId);
    }
    await openSession(kioskA, a.orgId);
    await openSession(b.report.id, b.orgId);
    await openSession(b.admin.id, b.orgId);
    await openSession(c.admin.id, c.orgId);
    await openSession(c.report.id, c.orgId);
    const sql = await db.appSql();
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
      sessionSecret: "a-secure-test-secret-with-at-least-32-characters",
    });
    // The admin who switches the setting on has 2FA; the manager too.
    await setTwoFactor(a.admin.id, true);
    await setTwoFactor(a.manager.id, true);
    await setRequired(a.orgId, true);
    // Org C requires 2FA while its admin has not enrolled (e.g. the setting
    // was switched on by an admin who later lost the factor).
    await setRequired(c.orgId, true);
  }, 120000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("still answers 401 without a session", async () => {
    expect((await call(null, "GET", "/v1/employees")).status).toBe(401);
  });

  it("blocks a member without 2FA on every other route", async () => {
    await expectEnrolmentRequired(
      await call(a.report.id, "GET", "/v1/employees"),
    );
    await expectEnrolmentRequired(await call(a.report.id, "GET", "/v1/org"));
    await expectEnrolmentRequired(
      await call(a.report.id, "POST", "/v1/time/clock", {
        eventType: "clock_in",
      }),
    );
    await expectEnrolmentRequired(
      await call(a.report.id, "GET", "/v1/settings/security"),
    );
  });

  it("applies to auditors too", async () => {
    await expectEnrolmentRequired(
      await call(a.auditor.id, "GET", "/v1/time/export/employees"),
    );
  });

  it("tells the web shell through GET /v1/me", async () => {
    const res = await call(a.report.id, "GET", "/v1/me");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      organization: { requireTwoFactor: true },
      twoFactorEnrolmentRequired: true,
    });
    const enrolled = await call(a.manager.id, "GET", "/v1/me");
    expect(await enrolled.json()).toMatchObject({
      twoFactorEnrolmentRequired: false,
    });
  });

  it("lets a member without 2FA list its sessions", async () => {
    expect((await call(a.report.id, "GET", "/v1/auth/sessions")).status).toBe(
      200,
    );
  });

  it("lets an enrolled member through", async () => {
    expect((await call(a.manager.id, "GET", "/v1/employees")).status).toBe(200);
  });

  it("lets a member enrol from the blocked session, then lets it through", async () => {
    await expectEnrolmentRequired(
      await call(a.peer.id, "GET", "/v1/employees"),
    );
    const setup = await call(a.peer.id, "POST", "/v1/auth/2fa/setup", {});
    expect(setup.status).toBe(200);
    const { secret } = (await setup.json()) as { secret: string };
    const enable = await call(a.peer.id, "POST", "/v1/auth/2fa/enable", {
      code: generateTotpCode(secret),
    });
    expect(enable.status).toBe(200);
    expect((await call(a.peer.id, "GET", "/v1/employees")).status).toBe(200);
  });

  it("refuses to create a personal access token for a member without 2FA", async () => {
    const res = await call(a.report.id, "POST", "/v1/tokens", {
      name: "blocked",
      scopes: ["read"],
    });
    await expectEnrolmentRequired(res);
    const [row] = await db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM personal_access_tokens
      WHERE user_id = ${a.report.id}`;
    expect(row?.n).toBe(0);
  });

  it("refuses an existing token of a member without 2FA, even on /v1/me", async () => {
    const { plainToken } = await withTenant(
      db.sql,
      { organizationId: a.orgId, userId: a.report.id },
      (tx) =>
        tokenRepo.createToken(tx, {
          userId: a.report.id,
          name: "pre-existing",
          scopes: ["read"],
        }),
    );
    await expectEnrolmentRequired(
      await call(plainToken, "GET", "/v1/employees"),
    );
    await expectEnrolmentRequired(await call(plainToken, "GET", "/v1/me"));
    await db.sql`DELETE FROM personal_access_tokens WHERE user_id = ${a.report.id}`;
  });

  it("does not block a kiosk device account", async () => {
    const me = await call(kioskA, "GET", "/v1/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      twoFactorEnrolmentRequired: false,
    });
    const punch = await call(kioskA, "POST", "/v1/time/kiosk/clock", {
      identifier: "nobody@fixture.invalid",
      pin: "0000",
      eventType: "clock_in",
    });
    const body = (await punch.json()) as { code?: string };
    expect(body.code).not.toBe(CODE);
  });

  it("leaves other organizations alone", async () => {
    expect((await call(b.report.id, "GET", "/v1/employees")).status).toBe(200);
    const me = await call(b.report.id, "GET", "/v1/me");
    expect(await me.json()).toMatchObject({
      twoFactorEnrolmentRequired: false,
    });
  });

  describe("SSO configuration routes", () => {
    it("refuses an admin without 2FA", async () => {
      await expectEnrolmentRequired(
        await call(c.admin.id, "GET", "/v1/sso/config"),
      );
      await expectEnrolmentRequired(
        await call(c.admin.id, "POST", "/v1/sso/config/disable", {}),
      );
    });

    it("lets the admin through once enrolled", async () => {
      await setTwoFactor(c.admin.id, true);
      try {
        // No stored configuration: 200 with null.
        const res = await call(c.admin.id, "GET", "/v1/sso/config");
        expect(res.status).toBe(200);
      } finally {
        await setTwoFactor(c.admin.id, false);
      }
    });
  });

  describe("personal access tokens of a member without 2FA", () => {
    const createFor = (userId: string, orgId: string, name: string) =>
      withTenant(db.sql, { organizationId: orgId, userId }, (tx) =>
        tokenRepo.createToken(tx, { userId, name, scopes: ["read"] }),
      );

    it("lets the session list and revoke the member's own tokens", async () => {
      const { token } = await createFor(c.report.id, c.orgId, "leaked");
      const list = await call(c.report.id, "GET", "/v1/tokens");
      expect(list.status).toBe(200);
      expect(
        ((await list.json()) as { id: string }[]).map((t) => t.id),
      ).toContain(token.id);
      const revoke = await call(
        c.report.id,
        "DELETE",
        `/v1/tokens/${token.id}`,
      );
      expect(revoke.status).toBe(200);
      const [row] = await db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM personal_access_tokens WHERE id = ${token.id}`;
      expect(row?.n).toBe(0);
    });

    it("does not reach another member's or another organization's token", async () => {
      const own = await createFor(c.admin.id, c.orgId, "other member");
      const foreign = await createFor(b.report.id, b.orgId, "other org");
      for (const id of [own.token.id, foreign.token.id]) {
        const res = await call(c.report.id, "DELETE", `/v1/tokens/${id}`);
        expect(res.status).toBe(404);
      }
      await db.sql`DELETE FROM personal_access_tokens
        WHERE id IN (${own.token.id}, ${foreign.token.id})`;
    });

    it("still refuses the token itself on the token routes", async () => {
      const { plainToken, token } = await createFor(
        c.report.id,
        c.orgId,
        "self-revoke",
      );
      // Token routes are session-only (none scope) and the token is blocked
      // anyway: only a session may list or revoke.
      expect((await call(plainToken, "GET", "/v1/tokens")).status).toBe(403);
      const res = await call(plainToken, "DELETE", `/v1/tokens/${token.id}`);
      expect(res.status).toBe(403);
      const [row] = await db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM personal_access_tokens WHERE id = ${token.id}`;
      expect(row?.n).toBe(1);
      await db.sql`DELETE FROM personal_access_tokens WHERE id = ${token.id}`;
    });
  });

  it("lets a member without 2FA sign out", async () => {
    const res = await call(a.report.id, "POST", "/v1/auth/sign-out", {});
    expect(res.status).toBeLessThan(300);
  });

  describe("switching the setting on", () => {
    it("refuses an admin without 2FA, so they cannot lock themselves out", async () => {
      const res = await call(b.admin.id, "PATCH", "/v1/settings/security", {
        requireTwoFactor: true,
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "TWO_FACTOR_REQUIRED_TO_ENFORCE",
      });
      const [org] = await db.sql<{ on: boolean }[]>`
        SELECT require_two_factor AS on FROM organizations WHERE id = ${b.orgId}`;
      expect(org?.on).toBe(false);
    });

    it("lets an admin with 2FA switch it on and off", async () => {
      await setTwoFactor(b.admin.id, true);
      for (const on of [true, false]) {
        const res = await call(b.admin.id, "PATCH", "/v1/settings/security", {
          requireTwoFactor: on,
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ requireTwoFactor: on });
      }
    });
  });
});
