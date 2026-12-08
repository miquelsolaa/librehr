import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  hashBearerToken,
  InvitationRepository,
  TokenRepository,
  withTenant,
} from "@librehr/db";
import type { FixturePerson } from "@librehr/testing";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import type { MailMessage } from "../src/ports/mail.js";
import {
  bootTwoTenantApp,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-005. Resending rotates the link of a pending invitation, so the matrix
// is about the invitation's tenant, the caller's role and its state.
describe("invitation resend (AUTH-005)", () => {
  let ctx: TwoTenantContext;
  let app: ReturnType<typeof createApp>;
  const sent: MailMessage[] = [];
  const cookies = new Map<string, string>();

  const cookieOf = (who: FixturePerson) => ({
    Cookie: `librehr_session=${cookies.get(who.id)}`,
  });
  const resend = (id: string, headers: Record<string, string> = {}) =>
    app.request(`/v1/invitations/${id}/resend`, {
      method: "POST",
      headers,
    });
  const lookup = (token: string) => app.request(`/v1/invitations/${token}`);
  const tokenHashOf = async (id: string) => {
    const [row] = await ctx.db.sql<{ token: string }[]>`
      SELECT token FROM invitations WHERE id = ${id}`;
    return row?.token;
  };
  const mailsTo = (email: string) => sent.filter((m) => m.to === email);
  /** The raw token in a sent invitation email (the link carries it). */
  const tokenInMail = (message: MailMessage) =>
    /[a-f0-9]{64}/.exec(`${message.text ?? ""}${message.html}`)?.[0];

  /** A pending invitation of `org`, created through the tenant repository. */
  const seed = async (
    org: FixturePerson,
    options: { role?: "employee" | "auditor" } = {},
  ) => {
    const sql = await ctx.db.appSql();
    const email = `${randomUUID()}@resend.example.invalid`;
    const created = await withTenant(
      sql,
      { organizationId: org.organizationId, userId: org.id },
      (tx) =>
        new InvitationRepository().create(tx, {
          email,
          role: options.role ?? "employee",
          invitedById: org.id,
          ...(options.role === "auditor"
            ? { accessExpiresAt: new Date(Date.now() + 30 * 86_400_000) }
            : {}),
        }),
    );
    return { id: created.id, email, token: created.token };
  };

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const sql = await ctx.db.appSql();
    const mailPort = {
      async sendMail(message: MailMessage) {
        sent.push(message);
      },
    };
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
      sessionSecret: "invitation-resend-secret-at-least-32-chars",
      trustProxy: 1,
      config: { appUrl: "https://resend.example.invalid" },
      mailPort,
    });
    for (const who of [ctx.a.admin, ctx.a.manager, ctx.a.report, ctx.b.admin]) {
      const token = randomUUID();
      cookies.set(who.id, token);
      await ctx.db
        .sql`INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${who.id}, ${hashBearerToken(token)}, now() + interval '1 hour', ${who.organizationId})`;
    }
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describe("POST /v1/invitations/:id/resend", () => {
    it("requires a session", async () => {
      const invite = await seed(ctx.a.admin);
      expect((await resend(invite.id)).status).toBe(401);
    });

    it("rotates the link, sends one email and stops the old link", async () => {
      const invite = await seed(ctx.a.admin);
      const before = sent.length;
      const res = await resend(invite.id, cookieOf(ctx.a.admin));
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { id: string; expiresAt: string };
      expect(body.id).toBe(invite.id);
      const days =
        (new Date(body.expiresAt).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThanOrEqual(7);

      expect(sent.length).toBe(before + 1);
      const mails = mailsTo(invite.email);
      expect(mails).toHaveLength(1);
      const newToken = tokenInMail(mails[0]!);
      expect(newToken).toBeTruthy();
      expect(newToken).not.toBe(invite.token);

      expect((await lookup(invite.token)).status).toBe(404);
      expect((await lookup(newToken!)).status).toBe(200);
    });

    it("refuses an accepted invitation with 409 and sends nothing", async () => {
      const invite = await seed(ctx.a.admin);
      await ctx.db
        .sql`UPDATE invitations SET accepted_at = now() WHERE id = ${invite.id}`;
      const before = sent.length;
      const hash = await tokenHashOf(invite.id);
      const res = await resend(invite.id, cookieOf(ctx.a.admin));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "INVITATION_NOT_PENDING",
      });
      expect(sent.length).toBe(before);
      expect(await tokenHashOf(invite.id)).toBe(hash);
    });

    it("refuses a cancelled invitation with 409 and keeps its link dead", async () => {
      const invite = await seed(ctx.a.admin, { role: "auditor" });
      // Cancelling an auditor invitation expires it now (DELETE /auditors/invitations).
      await ctx.db
        .sql`UPDATE invitations SET expires_at = now() WHERE id = ${invite.id}`;
      const before = sent.length;
      const res = await resend(invite.id, cookieOf(ctx.a.admin));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "INVITATION_NOT_PENDING",
      });
      expect(sent.length).toBe(before);
      // The link is dead: an expired invitation answers 410 on lookup.
      expect((await lookup(invite.token)).status).toBe(410);
    });

    it("refuses a manager and an employee with 403 and changes nothing", async () => {
      const invite = await seed(ctx.a.admin);
      const hash = await tokenHashOf(invite.id);
      const before = sent.length;
      for (const who of [ctx.a.manager, ctx.a.report]) {
        const res = await resend(invite.id, cookieOf(who));
        expect(res.status).toBe(403);
      }
      expect(sent.length).toBe(before);
      expect(await tokenHashOf(invite.id)).toBe(hash);
    });

    it("answers 404 to another tenant's admin and changes nothing", async () => {
      const invite = await seed(ctx.a.admin);
      const hash = await tokenHashOf(invite.id);
      const before = sent.length;
      const res = await resend(invite.id, cookieOf(ctx.b.admin));
      expect(res.status).toBe(404);
      expect(sent.length).toBe(before);
      expect(await tokenHashOf(invite.id)).toBe(hash);
    });

    it("answers 404 for an unknown or malformed id", async () => {
      expect((await resend(randomUUID(), cookieOf(ctx.a.admin))).status).toBe(
        404,
      );
      expect((await resend("not-a-uuid", cookieOf(ctx.a.admin))).status).toBe(
        404,
      );
    });

    it("refuses an admin-scoped personal access token for an auditor invitation", async () => {
      const invite = await seed(ctx.a.admin, { role: "auditor" });
      const raw = `lhr_test_${randomUUID()}`;
      await ctx.db
        .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
        VALUES (${ctx.a.admin.organizationId}, ${ctx.a.admin.id}, 'Resend matrix', ${TokenRepository.hashToken(raw)}, 'lhr_test', ${ctx.db.sql.json(["admin"])})`;
      const hash = await tokenHashOf(invite.id);
      const res = await resend(invite.id, {
        Authorization: `Bearer ${raw}`,
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
      expect(await tokenHashOf(invite.id)).toBe(hash);
    });

    it("writes an audit row with ids only and no token", async () => {
      const invite = await seed(ctx.a.admin);
      const res = await resend(invite.id, cookieOf(ctx.a.admin));
      expect(res.status).toBe(200);
      const [row] = await ctx.db.sql<{ metadata: unknown }[]>`
        SELECT metadata FROM audit_log
        WHERE action = 'invitation.resend' AND resource_id = ${invite.id}`;
      expect(row).toBeDefined();
      const raw = JSON.stringify(row);
      expect(raw).not.toContain(invite.token);
      expect(raw).not.toContain(invite.email);
    });
  });

  describe("rate limits (AUTH-005)", () => {
    it("returns 429 once an invitation has been resent the configured number of times", async () => {
      const limited = createApp({
        sql: await ctx.db.appSql(),
        authPort: new BetterAuthAdapter(await ctx.db.appSql()),
        rateLimitStore: isolatedRateLimitStore(await ctx.db.appSql()),
        trustProxy: 1,
        config: { appUrl: "https://resend.example.invalid" },
        mailPort: {
          async sendMail(message: MailMessage) {
            sent.push(message);
          },
        },
        rateLimits: {
          invitations: {
            resend: { windowMs: 60_000, max: 2 },
            resendUser: { windowMs: 60_000, max: 100 },
          },
        },
      });
      const invite = await seed(ctx.a.admin);
      const send = () =>
        limited.request(`/v1/invitations/${invite.id}/resend`, {
          method: "POST",
          headers: cookieOf(ctx.a.admin),
        });
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      const third = await send();
      expect(third.status).toBe(429);
      expect(third.headers.get("retry-after")).toBeTruthy();
      expect(await third.json()).toMatchObject({
        code: "RATE_LIMIT_EXCEEDED",
      });
    });
  });
});
