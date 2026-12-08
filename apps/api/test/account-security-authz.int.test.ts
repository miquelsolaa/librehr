import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateTotpCode } from "@librehr/core";
import { hashBearerToken, TokenRepository } from "@librehr/db";
import type { FixturePerson } from "@librehr/testing";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import type { MailMessage } from "../src/ports/mail.js";
import {
  bootTwoTenantApp,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-001 / AUTH-003. The resource here is a global account, not an org row:
// use real sessions and PATs, with separate people in both organizations.
describe("account security authorization matrix", () => {
  let ctx: TwoTenantContext;
  let app: ReturnType<typeof createApp>;
  const sessions = new Map<string, string>();
  const factors = new Map<
    string,
    { secret: string; recoveryCodes: string[] }
  >();
  const sent: MailMessage[] = [];
  const people = () =>
    [ctx.a, ctx.b].flatMap((org) => PERSONAS.map((role) => org[role]));
  /** The admin of the other tenant: the cross-tenant victim of each request. */
  const foreignAdmin = (person: FixturePerson) =>
    person.organizationId === ctx.a.orgId ? ctx.b.admin : ctx.a.admin;
  const verifiedFlag = async (id: string) => {
    const [row] = await ctx.db.sql<{ verified: boolean }[]>`
      SELECT email_verified AS verified FROM users WHERE id = ${id}`;
    return row;
  };
  const cookie = (person: FixturePerson) => ({
    Cookie: `librehr_session=${sessions.get(person.id)}`,
  });
  const post = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  const state = async (id: string) => {
    const [row] = await ctx.db.sql<
      { enabled: boolean; pending: string | null; secret: string | null }[]
    >`
      SELECT two_factor_enabled AS enabled, two_factor_pending_secret AS pending, two_factor_secret AS secret FROM users WHERE id = ${id}`;
    return row;
  };
  const pat = async (who: FixturePerson) => {
    const raw = `lhr_test_${randomUUID()}`;
    await ctx.db
      .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${who.organizationId}, ${who.id}, 'Account matrix', ${TokenRepository.hashToken(raw)}, 'lhr_test', ${ctx.db.sql.json(["admin"])})`;
    return raw;
  };
  const refusesPat = (path: string, body: unknown) =>
    it("rejects an admin-scoped PAT without changing the account", async () => {
      const who = ctx.a.admin;
      const before = await state(who.id);
      const token = await pat(who);
      const res = await post(path, body, { Authorization: `Bearer ${token}` });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      expect(await state(who.id)).toEqual(before);
    });

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const sql = await ctx.db.appSql();
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
      sessionSecret: "account-matrix-session-secret-at-least-32-chars",
      trustProxy: 1,
      config: { appUrl: "https://matrix.example.invalid" },
      mailPort: {
        async sendMail(message) {
          sent.push(message);
        },
      },
    });
    for (const person of people()) {
      const token = randomUUID();
      sessions.set(person.id, token);
      await ctx.db
        .sql`INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${person.id}, ${hashBearerToken(token)}, now() + interval '1 hour', ${person.organizationId})`;
    }
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describe("POST /v1/auth/2fa/setup", () => {
    it("requires a session", async () => {
      expect((await post("/v1/auth/2fa/setup", {})).status).toBe(401);
    });
    refusesPat("/v1/auth/2fa/setup", {});
    it("sets up every role in each tenant without changing another user", async () => {
      for (const person of people()) {
        const other =
          person.organizationId === ctx.a.orgId ? ctx.b.report : ctx.a.report;
        const before = await state(other.id);
        const foreign = foreignAdmin(person);
        const foreignBefore = await state(foreign.id);
        const res = await post("/v1/auth/2fa/setup", {}, cookie(person));
        expect(res.status, await res.clone().text()).toBe(200);
        const factor = (await res.json()) as {
          secret: string;
          recoveryCodes: string[];
        };
        expect(factor.secret).toBeTruthy();
        expect(factor.recoveryCodes.length).toBeGreaterThan(0);
        factors.set(person.id, factor);
        expect((await state(person.id))?.pending).toBeTruthy();
        if (person.id !== other.id)
          expect(await state(other.id)).toEqual(before);
        expect(await state(foreign.id)).toEqual(foreignBefore);
      }
    });
  });
  describe("POST /v1/auth/2fa/enable", () => {
    it("requires a session", async () => {
      expect(
        (await post("/v1/auth/2fa/enable", { code: "123456" })).status,
      ).toBe(401);
    });
    refusesPat("/v1/auth/2fa/enable", { code: "123456" });
    it("rejects a malformed code without enabling the factor", async () => {
      const who = ctx.a.admin;
      const before = await state(who.id);
      expect(
        (await post("/v1/auth/2fa/enable", { code: "invalid" }, cookie(who)))
          .status,
      ).toBe(400);
      expect(await state(who.id)).toEqual(before);
    });
    it("enables each role's own factor and leaves another user's sessions and factor intact", async () => {
      for (const person of people()) {
        const factor = factors.get(person.id);
        if (!factor) throw new Error("missing pending factor");
        const other =
          person.organizationId === ctx.a.orgId ? ctx.b.report : ctx.a.report;
        const before = await state(other.id);
        const foreignBefore = await state(foreignAdmin(person).id);
        const res = await post(
          "/v1/auth/2fa/enable",
          { code: generateTotpCode(factor.secret) },
          cookie(person),
        );
        expect(res.status, await res.clone().text()).toBe(200);
        expect((await state(person.id))?.enabled).toBe(true);
        expect(await state(other.id)).toEqual(before);
        expect(await state(foreignAdmin(person).id)).toEqual(foreignBefore);
        expect(
          (await app.request("/v1/me", { headers: cookie(other) })).status,
        ).toBe(200);
      }
    });
  });
  describe("POST /v1/auth/2fa/disable", () => {
    it("requires a session", async () => {
      expect(
        (await post("/v1/auth/2fa/disable", { code: "123456" })).status,
      ).toBe(401);
    });
    refusesPat("/v1/auth/2fa/disable", { code: "123456" });
    it("rejects an invalid code without disabling the factor", async () => {
      const who = ctx.a.admin;
      const before = await state(who.id);
      expect((await post("/v1/auth/2fa/disable", {}, cookie(who))).status).toBe(
        401,
      );
      expect(await state(who.id)).toEqual(before);
    });
    it("lets each role disable only its own factor", async () => {
      for (const person of people()) {
        const code = factors.get(person.id)?.recoveryCodes[0];
        if (!code) throw new Error("missing recovery code");
        const other =
          person.organizationId === ctx.a.orgId ? ctx.b.report : ctx.a.report;
        const before = await state(other.id);
        const foreignBefore = await state(foreignAdmin(person).id);
        const res = await post(
          "/v1/auth/2fa/disable",
          { code },
          cookie(person),
        );
        expect(res.status, await res.clone().text()).toBe(200);
        expect((await state(person.id))?.enabled).toBe(false);
        expect(await state(other.id)).toEqual(before);
        expect(await state(foreignAdmin(person).id)).toEqual(foreignBefore);
        expect(
          (await app.request("/v1/me", { headers: cookie(other) })).status,
        ).toBe(200);
      }
    });
  });
  describe("POST /v1/auth/email-verification", () => {
    it("requires a session", async () => {
      expect((await post("/v1/auth/email-verification", {})).status).toBe(401);
    });
    refusesPat("/v1/auth/email-verification", {});
    it("rejects an unsupported locale", async () => {
      expect(
        (
          await post(
            "/v1/auth/email-verification",
            { locale: "invalid" },
            cookie(ctx.a.admin),
          )
        ).status,
      ).toBe(400);
    });
    it("sends every role a link only to its own account", async () => {
      for (const person of people()) {
        const before = sent.length;
        const foreign = foreignAdmin(person);
        const foreignVerified = await verifiedFlag(foreign.id);
        const res = await post(
          "/v1/auth/email-verification",
          { locale: "en" },
          { ...cookie(person), "X-Forwarded-For": randomUUID() },
        );
        expect(res.status, await res.clone().text()).toBe(202);
        await vi.waitFor(() => {
          expect(sent.slice(before).map((m) => m.to)).toEqual([person.email]);
        });
        expect(await verifiedFlag(foreign.id)).toEqual(foreignVerified);
      }
    });
  });
});
