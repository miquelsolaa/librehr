import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FixturePerson } from "@librehr/testing";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// AUTH-003 / AUTH-004: the refusals of the admin two-factor reset that guard
// other organizations and the SSO break-glass admin. The authorization matrix
// is in member-two-factor-reset-authz.int.test.ts.
describe("member two-factor reset refusals (AUTH-003)", () => {
  let ctx: TwoTenantContext;
  const enable = (who: FixturePerson) => ctx.db.sql`
    UPDATE users SET two_factor_enabled = true, two_factor_secret = 'sealed',
      two_factor_recovery_codes = '["code"]', two_factor_last_step = 7
    WHERE id = ${who.id}`;
  const enabled = async (who: FixturePerson) =>
    (
      await ctx.db.sql<{ enabled: boolean }[]>`
        SELECT two_factor_enabled AS enabled FROM users WHERE id = ${who.id}`
    )[0]?.enabled;
  const reset = (as: FixturePerson, who: FixturePerson) =>
    ctx.app.request(`/v1/employees/${who.employeeId}/two-factor/reset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${as.id}` },
    });
  const codeOf = async (res: Response) =>
    ((await res.json()) as { code?: string }).code;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
  }, 120000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  it("refuses the only break-glass admin of an organization that requires SSO", async () => {
    const who = ctx.b.manager;
    await ctx.db.sql`UPDATE memberships SET role = 'admin'
      WHERE organization_id = ${ctx.b.orgId} AND user_id = ${who.id}`;
    await enable(who);
    await ctx.db.sql`INSERT INTO sso_configurations
      (organization_id, provider, client_id, client_secret, issuer_url,
       enabled, enforce_sso, allowed_domains)
      VALUES (${ctx.b.orgId}, 'generic_oidc', 'client', 'stored-secret-value',
        'https://idp.example.invalid', true, true, ${ctx.db.sql.json(["fixture.invalid"])})`;
    try {
      const res = await reset(ctx.b.admin, who);
      expect(res.status).toBe(409);
      expect(await codeOf(res)).toBe("SSO_BREAK_GLASS_REQUIRED");
      expect(await enabled(who)).toBe(true);
    } finally {
      await ctx.db.sql`DELETE FROM sso_configurations
        WHERE organization_id = ${ctx.b.orgId}`;
      await ctx.db.sql`UPDATE memberships SET role = 'manager'
        WHERE organization_id = ${ctx.b.orgId} AND user_id = ${who.id}`;
    }
  });

  it("answers 'no second factor' before looking at other organizations", async () => {
    // Otherwise the answer would tell the admin whether a member without
    // 2FA also belongs to another tenant.
    const who = ctx.a.peer;
    await ctx.db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${ctx.b.orgId}, ${who.id}, 'employee')`;
    const res = await reset(ctx.a.admin, who);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("TWO_FACTOR_NOT_ENABLED");
  });

  it("leaves to the operator a member whose access elsewhere has lapsed", async () => {
    const who = ctx.a.report;
    await enable(who);
    await ctx.db.sql`INSERT INTO memberships
      (organization_id, user_id, role, access_expires_at)
      VALUES (${ctx.b.orgId}, ${who.id}, 'auditor', now() - interval '1 day')`;
    const res = await reset(ctx.a.admin, who);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("TWO_FACTOR_RESET_OTHER_ORGANIZATION");
    expect(await enabled(who)).toBe(true);
  });

  it("leaves to the operator a member terminated in another organization", async () => {
    const who = ctx.a.manager;
    await enable(who);
    await ctx.db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${ctx.b.orgId}, ${who.id}, 'employee')`;
    await ctx.db.sql`INSERT INTO employees
      (organization_id, user_id, first_name, last_name, email, status, termination_date)
      VALUES (${ctx.b.orgId}, ${who.id}, 'Former', 'Member', 'former@fixture.invalid',
        'terminated', '2020-01-31')`;
    const res = await reset(ctx.a.admin, who);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("TWO_FACTOR_RESET_OTHER_ORGANIZATION");
    expect(await enabled(who)).toBe(true);
  });

  it("sees an invitation to another organization accepted while it waits", async () => {
    // Invitation accept locks the users row (FOR UPDATE) before it adds the
    // membership; the reset takes the same lock before it looks.
    const who = ctx.b.report;
    await enable(who);
    let pending: Promise<Response> | undefined;
    await ctx.db.sql.begin(async (tx) => {
      const [self] = await tx<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM users WHERE id = ${who.id} FOR UPDATE`;
      await tx`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${ctx.a.orgId}, ${who.id}, 'employee')`;
      pending = Promise.resolve(reset(ctx.b.admin, who));
      await vi.waitFor(
        async () => {
          const [row] = await ctx.db.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if (!row?.n) throw new Error("the reset has not blocked");
        },
        { timeout: 10000, interval: 20 },
      );
    });
    const res = await pending!;
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("TWO_FACTOR_RESET_OTHER_ORGANIZATION");
    expect(await enabled(who)).toBe(true);
  });
});
