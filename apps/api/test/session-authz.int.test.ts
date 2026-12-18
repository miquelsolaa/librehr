import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashBearerToken, TokenRepository } from "@librehr/db";
import type { FixturePerson } from "@librehr/testing";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-002. Sessions are global rows owned by one user, so the matrix is:
// the owner, a colleague in the same tenant, and an admin in the other tenant.
describe("session management (AUTH-002)", () => {
  let ctx: TwoTenantContext;
  let app: ReturnType<typeof createApp>;
  const tokens = new Map<string, string>();
  const rowIds = new Map<string, string>();

  const cookieFor = (token: string) => ({ Cookie: `librehr_session=${token}` });
  const insertSession = async (who: FixturePerson, label: string) => {
    const token = randomUUID();
    const [row] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO sessions (user_id, token, expires_at, organization_id)
      VALUES (${who.id}, ${hashBearerToken(token)}, now() + interval '1 hour', ${who.organizationId})
      RETURNING id`;
    tokens.set(label, token);
    rowIds.set(label, row!.id);
    return token;
  };
  const list = (token: string) =>
    app.request("/v1/auth/sessions", { headers: cookieFor(token) });
  const revoke = (token: string, id: string) =>
    app.request(`/v1/auth/sessions/${id}`, {
      method: "DELETE",
      headers: cookieFor(token),
    });
  const isLive = async (token: string) => (await list(token)).status === 200;
  const pat = async (who: FixturePerson) => {
    const raw = `lhr_test_${randomUUID()}`;
    await ctx.db
      .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${who.organizationId}, ${who.id}, 'Session matrix', ${TokenRepository.hashToken(raw)}, 'lhr_test', ${ctx.db.sql.json(["admin"])})`;
    return raw;
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const sql = await ctx.db.appSql();
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
      sessionSecret: "session-management-secret-at-least-32-chars",
      trustProxy: 1,
      config: { appUrl: "https://sessions.example.invalid" },
    });
    await insertSession(ctx.a.admin, "a-admin-current");
    await insertSession(ctx.a.admin, "a-admin-other");
    await insertSession(ctx.a.report, "a-report");
    await insertSession(ctx.b.admin, "b-admin");
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describe("GET /v1/auth/sessions", () => {
    it("requires a session", async () => {
      const res = await app.request("/v1/auth/sessions");
      expect(res.status).toBe(401);
    });

    it("lists only the signed-in user's own sessions, without tokens or addresses", async () => {
      const res = await list(tokens.get("a-admin-current")!);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: { id: string; isCurrent: boolean }[];
      };
      const ids = body.items.map((item) => item.id).sort();
      expect(ids).toEqual(
        [rowIds.get("a-admin-current"), rowIds.get("a-admin-other")].sort(),
      );
      expect(
        body.items.find((item) => item.id === rowIds.get("a-admin-current"))
          ?.isCurrent,
      ).toBe(true);
      expect(
        body.items.find((item) => item.id === rowIds.get("a-admin-other"))
          ?.isCurrent,
      ).toBe(false);
      const raw = JSON.stringify(body);
      for (const token of tokens.values()) expect(raw).not.toContain(token);
      expect(raw).not.toContain(hashBearerToken(tokens.get("a-admin-other")!));
      expect(raw).not.toMatch(/token|ip_?address|user_?agent/i);
    });
  });

  describe("DELETE /v1/auth/sessions/:id", () => {
    it("requires a session", async () => {
      const res = await app.request(
        `/v1/auth/sessions/${rowIds.get("a-admin-other")}`,
        { method: "DELETE" },
      );
      expect(res.status).toBe(401);
    });

    it("refuses another user's session in the same tenant and leaves it valid", async () => {
      const res = await revoke(
        tokens.get("a-admin-current")!,
        rowIds.get("a-report")!,
      );
      expect(res.status).toBe(404);
      expect(await isLive(tokens.get("a-report")!)).toBe(true);
    });

    it("refuses a session of another tenant's admin and leaves it valid", async () => {
      const res = await revoke(
        tokens.get("a-admin-current")!,
        rowIds.get("b-admin")!,
      );
      expect(res.status).toBe(404);
      expect(await isLive(tokens.get("b-admin")!)).toBe(true);
    });

    it("refuses an unknown id with 404", async () => {
      const res = await revoke(tokens.get("a-admin-current")!, randomUUID());
      expect(res.status).toBe(404);
    });

    it("ends one of the user's own sessions and leaves the current one", async () => {
      const res = await revoke(
        tokens.get("a-admin-current")!,
        rowIds.get("a-admin-other")!,
      );
      expect(res.status).toBe(200);
      expect(await isLive(tokens.get("a-admin-other")!)).toBe(false);
      expect(await isLive(tokens.get("a-admin-current")!)).toBe(true);
    });

    it("signs the user out when the current session is revoked", async () => {
      const token = await insertSession(ctx.a.manager, "a-manager-current");
      const id = rowIds.get("a-manager-current")!;
      const res = await revoke(token, id);
      expect(res.status).toBe(200);
      expect(res.headers.get("set-cookie")).toMatch(/librehr_session=;/);
      expect(await isLive(token)).toBe(false);
    });

    it("refuses a personal access token with 403 and changes nothing", async () => {
      const token = await insertSession(ctx.a.peer, "a-peer");
      const raw = await pat(ctx.a.admin);
      const bearer = { Authorization: `Bearer ${raw}` };
      const listed = await app.request("/v1/auth/sessions", {
        headers: bearer,
      });
      expect(listed.status).toBe(403);
      expect(await listed.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      const res = await app.request(
        `/v1/auth/sessions/${rowIds.get("a-peer")}`,
        {
          method: "DELETE",
          headers: bearer,
        },
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      expect(await isLive(token)).toBe(true);
    });

    it("writes an audit row with ids only and no token", async () => {
      const [row] = await ctx.db.sql<
        { action: string; resourceId: string; metadata: unknown }[]
      >`
        SELECT action, resource_id AS "resourceId", metadata
        FROM audit_log
        WHERE action = 'auth.session.revoke' AND resource_id = ${rowIds.get("a-admin-other")!}`;
      expect(row).toBeDefined();
      expect(JSON.stringify(row)).not.toContain(
        hashBearerToken(tokens.get("a-admin-other")!),
      );
      expect(JSON.stringify(row)).not.toContain(tokens.get("a-admin-other")!);
    });
  });

  describe("DELETE /v1/auth/sessions (sign out everywhere)", () => {
    const everywhere = (headers: Record<string, string>) =>
      app.request("/v1/auth/sessions", { method: "DELETE", headers });

    it("requires a session", async () => {
      expect((await everywhere({})).status).toBe(401);
    });

    it("refuses a personal access token with 403 and changes nothing", async () => {
      const token = await insertSession(ctx.a.peer, "a-peer-everywhere");
      const raw = await pat(ctx.a.peer);
      const res = await everywhere({ Authorization: `Bearer ${raw}` });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      expect(await isLive(token)).toBe(true);
    });

    it("ends every other session of the user and keeps the current one", async () => {
      const current = await insertSession(ctx.b.report, "b-report-current");
      const other = await insertSession(ctx.b.report, "b-report-other");
      // A session not yet bound to an organization is the user's too.
      const unbound = randomUUID();
      await ctx.db.sql`
        INSERT INTO sessions (user_id, token, expires_at)
        VALUES (${ctx.b.report.id}, ${hashBearerToken(unbound)}, now() + interval '1 hour')`;
      const colleague = await insertSession(ctx.b.manager, "b-manager");
      const res = await everywhere(cookieFor(current));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ revoked: 2 });
      expect(await isLive(other)).toBe(false);
      expect(await isLive(unbound)).toBe(false);
      expect(await isLive(current)).toBe(true);
      // Nobody else's sessions, in this tenant or the other one.
      expect(await isLive(colleague)).toBe(true);
      expect(await isLive(tokens.get("a-report")!)).toBe(true);
      expect(await isLive(tokens.get("b-admin")!)).toBe(true);
    });

    it("answers 0 when there is no other session", async () => {
      const res = await everywhere(cookieFor(tokens.get("b-report-current")!));
      expect(await res.json()).toEqual({ revoked: 0 });
    });

    it("writes an audit row with the count and no token", async () => {
      const rows = await ctx.db.sql<{ metadata: unknown }[]>`
        SELECT metadata FROM audit_log
        WHERE action = 'auth.session.revoke_others'
          AND actor_id = ${ctx.b.report.id}
        ORDER BY created_at`;
      expect(rows.map((r) => r.metadata)).toEqual([
        { sessionsRevoked: 2 },
        { sessionsRevoked: 0 },
      ]);
    });
  });
});
