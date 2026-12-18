import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashBearerToken, TokenRepository } from "@librehr/db";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// AUTH-003 (finding 13): an admin resets the lost second factor of another
// member of their organization only. The member signs in with their password
// and enrols again; their sessions and tokens end.
describe("member two-factor reset (AUTH-003)", () => {
  let ctx: TwoTenantContext;
  const path = (employeeId: string) =>
    `/v1/employees/${employeeId}/two-factor/reset`;
  const enable = (who: FixturePerson) => ctx.db.sql`
    UPDATE users SET two_factor_enabled = true, two_factor_secret = 'sealed',
      two_factor_recovery_codes = '["code"]', two_factor_last_step = 7
    WHERE id = ${who.id}`;
  const state = async (who: FixturePerson) =>
    (
      await ctx.db.sql<
        { enabled: boolean; secret: string | null; step: string | null }[]
      >`SELECT two_factor_enabled AS enabled, two_factor_secret AS secret,
          two_factor_last_step AS step FROM users WHERE id = ${who.id}`
    )[0];
  const reset = (as: FixturePerson, employeeId: string) =>
    ctx.app.request(path(employeeId), {
      method: "POST",
      headers: { Authorization: `Bearer ${as.id}` },
    });

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const who of [ctx.a.peer, ctx.a.report, ctx.b.peer, ctx.a.manager])
      await enable(who);
  }, 120000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(() => ctx, {
    method: "POST",
    route: "/v1/employees/:id/two-factor/reset",
    path: (c) => path(c.a.peer.employeeId),
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toEqual({ sessionsRevoked: 0, tokensRevoked: 0 }),
    },
    crossTenant: [
      {
        label: "another tenant's employee",
        request: (c) => ({ path: path(c.b.peer.employeeId) }),
        verify: async (c) =>
          expect((await state(c.b.peer))?.enabled).toBe(true),
      },
    ],
  });

  describe("rules", () => {
    it("clears the factor, ends sessions and tokens, and audits ids only", async () => {
      const who = ctx.a.report;
      const token = randomUUID();
      await ctx.db.sql`
        INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${who.id}, ${hashBearerToken(token)}, now() + interval '1 hour', ${who.organizationId})`;
      await ctx.db.sql`
        INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
        VALUES (${who.organizationId}, ${who.id}, 'Reset', ${TokenRepository.hashToken(`lhr_test_${token}`)},
          'lhr_test', ${ctx.db.sql.json(["read"])})`;
      const res = await reset(ctx.a.admin, who.employeeId);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        sessionsRevoked: 1,
        tokensRevoked: 1,
      });
      expect(await state(who)).toEqual({
        enabled: false,
        secret: null,
        step: null,
      });
      const [audit] = await ctx.db.sql<
        { actorId: string; resourceId: string; metadata: unknown }[]
      >`SELECT actor_id AS "actorId", resource_id AS "resourceId", metadata
        FROM audit_log WHERE action = 'auth.2fa.reset' AND resource_id = ${who.id}`;
      expect(audit).toEqual({
        actorId: ctx.a.admin.id,
        resourceId: who.id,
        metadata: {
          employeeId: who.employeeId,
          sessionsRevoked: 1,
          tokensRevoked: 1,
        },
      });
    });

    it("answers 409 when the member has no second factor", async () => {
      const res = await reset(ctx.a.admin, ctx.a.report.employeeId);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "TWO_FACTOR_NOT_ENABLED",
      });
    });

    it("refuses the admin's own account", async () => {
      await enable(ctx.a.admin);
      const res = await reset(ctx.a.admin, ctx.a.admin.employeeId);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "TWO_FACTOR_RESET_SELF" });
      expect((await state(ctx.a.admin))?.enabled).toBe(true);
    });

    it("leaves a member of another organization too to the operator", async () => {
      const who = ctx.a.manager;
      await ctx.db.sql`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${ctx.b.orgId}, ${who.id}, 'employee')`;
      const res = await reset(ctx.a.admin, who.employeeId);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "TWO_FACTOR_RESET_OTHER_ORGANIZATION",
      });
      expect((await state(who))?.enabled).toBe(true);
    });

    it("refuses an admin-scoped personal access token", async () => {
      const raw = `lhr_test_${randomUUID()}`;
      await ctx.db.sql`
        INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
        VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'Admin', ${TokenRepository.hashToken(raw)},
          'lhr_test', ${ctx.db.sql.json(["admin"])})`;
      await enable(ctx.a.report);
      const res = await ctx.app.request(path(ctx.a.report.employeeId), {
        method: "POST",
        headers: { Authorization: `Bearer ${raw}` },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      expect((await state(ctx.a.report))?.enabled).toBe(true);
    });

    it("answers 404 for a malformed or unknown employee id", async () => {
      expect((await reset(ctx.a.admin, "not-a-uuid")).status).toBe(404);
      expect((await reset(ctx.a.admin, randomUUID())).status).toBe(404);
    });
  });
});
