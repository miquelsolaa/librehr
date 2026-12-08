import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TokenRepository } from "@librehr/db";
import type { OutboundSender } from "../src/lib/outbound-request.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type Persona,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// Integrations and reports: ADM-006 personal access tokens and outbound
// webhooks, RPT-001 summary, RPT-002 gestoria export, PRD section 8 "RLS
// tenant isolation verified by tests". Runs on the RLS-bound librehr_app
// pool. No network: DNS and the outbound sender are stubs that throw, and
// the suite asserts the sender was never called.
const DENIED = ["manager", "report", "peer", "auditor"] as const;

describe("integrations and reports authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  const sendWebhook = vi.fn<OutboundSender>(() => {
    throw new Error("no outbound requests in this suite");
  });
  /** One personal access token per persona of tenant A. */
  const ownTokens = new Map<Persona, string>();
  /** A second webhook of tenant A, consumed by the DELETE success case. */
  let aSpareWebhookId = "";
  /** Tenant B's webhook secret as seeded, to prove no rotation happened. */
  let bSecret = "";

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      config: {
        resolveHost: () => Promise.reject(new Error("no DNS in tests")),
        sendWebhook,
      },
    });
    const { sql } = ctx.db;
    for (const persona of PERSONAS) {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO personal_access_tokens (organization_id, user_id, name,
                                            token_hash, prefix, scopes)
        VALUES (${ctx.a.orgId}, ${ctx.a[persona].id}, 'Matrix token',
                ${randomBytes(32).toString("hex")}, 'lhr_mtx', '["*"]'::jsonb)
        RETURNING id`;
      if (row) ownTokens.set(persona, row.id);
    }
    const [hook] = await sql<{ id: string }[]>`
      INSERT INTO webhooks (organization_id, name, url, secret)
      VALUES (${ctx.a.orgId}, 'Spare webhook',
              'https://hooks.fixture.invalid/spare', 'whsec_fixture_spare')
      RETURNING id`;
    aSpareWebhookId = hook?.id ?? "";
    bSecret = (await webhookRow(ctx.rb.webhookId))?.secret ?? "";
  });
  afterAll(async () => {
    expect(sendWebhook).not.toHaveBeenCalled();
    if (ctx) await ctx.db.close();
  });

  const tokenExists = async (id: string) =>
    (await ctx.db.sql`SELECT 1 FROM personal_access_tokens WHERE id = ${id}`)
      .length === 1;
  const auditRows = async (resourceId: string) =>
    (
      await ctx.db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM audit_log
        WHERE resource_id = ${resourceId}`
    )[0]?.n ?? -1;
  const webhookRow = async (id: string) =>
    (
      await ctx.db.sql<{ name: string; secret: string; enabled: boolean }[]>`
        SELECT name, secret, enabled FROM webhooks WHERE id = ${id}`
    )[0];
  const del = (path: string, persona: Persona | null) =>
    ctx.app.request(path, {
      method: "DELETE",
      headers: persona ? as(ctx.a[persona]) : {},
    });

  describe("DELETE /v1/tokens/:id (ADM-006)", () => {
    // Any member manages their own tokens, so there is no 403 dimension:
    // someone else's token, in either tenant, is a 404 (no oracle).
    it("returns 401 without a session and keeps the token", async () => {
      const res = await del(`/v1/tokens/${ctx.ra.tokenId}`, null);
      expect(res.status).toBe(401);
      expect(await tokenExists(ctx.ra.tokenId)).toBe(true);
    });

    for (const persona of PERSONAS) {
      it(`revokes ${persona}'s own token and audits it`, async () => {
        const id = ownTokens.get(persona) ?? "";
        const res = await del(`/v1/tokens/${id}`, persona);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        expect(await tokenExists(id)).toBe(false);
        const [audit] = await ctx.db.sql<{ organizationId: string }[]>`
          SELECT organization_id AS "organizationId" FROM audit_log
          WHERE resource_id = ${id} AND action = 'token.revoke'`;
        expect(audit?.organizationId).toBe(ctx.a.orgId);
      });
    }

    it("returns 404 for another user's token in the same org", async () => {
      const res = await del(`/v1/tokens/${ctx.ra.tokenId}`, "manager");
      expect(res.status).toBe(404);
      expect(await tokenExists(ctx.ra.tokenId)).toBe(true);
      expect(await auditRows(ctx.ra.tokenId)).toBe(0);
    });

    it("cross-tenant: tenant B's token -> 404, token kept", async () => {
      const path = `/v1/tokens/${ctx.rb.tokenId}`;
      const res = await del(path, "admin");
      expect(res.status).toBe(404);
      expectNoLeak(await res.text(), tenantMarkers(ctx.b, ctx.rb), path);
      expect(await tokenExists(ctx.rb.tokenId)).toBe(true);
      expect(await auditRows(ctx.rb.tokenId)).toBe(0);
    });

    it("returns 404 for a malformed id, never 500", async () => {
      const res = await del("/v1/tokens/not-a-uuid", "admin");
      expect(res.status).toBe(404);
    });
  });

  describe("webhooks (ADM-006)", () => {
    describeEndpoint(get, {
      method: "PATCH",
      route: "/v1/webhooks/:id",
      path: (c) => `/v1/webhooks/${c.ra.webhookId}`,
      validBody: () => ({ name: "Renamed webhook" }),
      invalidBody: () => ({ name: "" }),
      malformedJson: true,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body, c) => {
          expect(body).toMatchObject({
            id: c.ra.webhookId,
            name: "Renamed webhook",
          });
          // The secret is only returned when it is rotated.
          expect(body).not.toHaveProperty("secret");
        },
      },
      crossTenant: [
        {
          label: "rename tenant B's webhook",
          request: (c) => ({ path: `/v1/webhooks/${c.rb.webhookId}` }),
          verify: async (c) => {
            expect((await webhookRow(c.rb.webhookId))?.name).toBe(
              "Fixture webhook",
            );
            expect(await auditRows(c.rb.webhookId)).toBe(0);
          },
        },
        {
          label: "rotate tenant B's secret and disable it",
          request: (c) => ({
            path: `/v1/webhooks/${c.rb.webhookId}`,
            body: { rotateSecret: true, enabled: false },
          }),
          verify: async (c) => {
            const row = await webhookRow(c.rb.webhookId);
            expect(row?.secret).toBe(bSecret);
            expect(row?.enabled).toBe(true);
            expect(await auditRows(c.rb.webhookId)).toBe(0);
          },
        },
      ],
    });

    describeEndpoint(get, {
      method: "DELETE",
      route: "/v1/webhooks/:id",
      path: () => `/v1/webhooks/${aSpareWebhookId}`,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body) => expect(body).toEqual({ success: true }),
      },
      crossTenant: [
        {
          label: "delete tenant B's webhook",
          request: (c) => ({ path: `/v1/webhooks/${c.rb.webhookId}` }),
          verify: async (c) => {
            expect(await webhookRow(c.rb.webhookId)).toBeDefined();
            expect(await auditRows(c.rb.webhookId)).toBe(0);
          },
        },
      ],
    });

    it("the DELETE success removed the row and audited it in tenant A", async () => {
      expect(await webhookRow(aSpareWebhookId)).toBeUndefined();
      const [audit] = await ctx.db.sql<{ organizationId: string }[]>`
        SELECT organization_id AS "organizationId" FROM audit_log
        WHERE resource_id = ${aSpareWebhookId} AND action = 'webhook.deleted'`;
      expect(audit?.organizationId).toBe(ctx.a.orgId);
    });
  });

  describe("GET /v1/reports/summary (RPT-001)", () => {
    // Admin session only, like /reports/headcount: other roles and personal
    // access tokens get 403 before any report work (#284). Figures and
    // cross-tenant isolation: reports-summary.int.test.ts.
    const summary = (persona: Persona | null) =>
      ctx.app.request(
        "/v1/reports/summary?startDate=2026-03-01&endDate=2026-03-31",
        { headers: persona ? as(ctx.a[persona]) : {} },
      );

    it("returns 401 without a session", async () => {
      expect((await summary(null)).status).toBe(401);
    });

    it("lets admin past the role check", async () => {
      // The shared fixture's employees lack single, dated employments, so
      // the report itself refuses with 409 rather than guessing.
      const res = await summary("admin");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "REPORT_DATA_INCOMPLETE",
      });
    });

    for (const persona of DENIED) {
      it(`returns 403 to ${persona} before the report is reached`, async () => {
        const res = await summary(persona);
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
      });
    }

    it("returns 403 to an admin's personal access token", async () => {
      const pat = `lhr_${randomBytes(24).toString("hex")}`;
      await ctx.db.sql`
        INSERT INTO personal_access_tokens (organization_id, user_id, name,
                                            token_hash, prefix, scopes)
        VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'Summary token',
                ${TokenRepository.hashToken(pat)}, 'lhr_sum', '["admin"]'::jsonb)`;
      const res = await ctx.app.request(
        "/v1/reports/summary?startDate=2026-03-01&endDate=2026-03-31",
        { headers: { Authorization: `Bearer ${pat}` } },
      );
      expect(res.status).toBe(403);
    });
  });

  describe("RPT-002 gestoria export", () => {
    // The shared fixture lacks employment rows. The successful export and
    // cross-tenant checks use dated employments in the dedicated suite.
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/reports/gestoria/export",
      path: () => "/v1/reports/gestoria/export?periodYearMonth=2026-03",
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 409,
        assert: (body) =>
          expect(body).toMatchObject({ code: "REPORT_DATA_INCOMPLETE" }),
      },
      // The route takes no employee, location or organization filter. A
      // tenant B organization id in the query is ignored, so the answer is the
      // tenant A answer (409, no rows here) and B's identifiers stay out of it.
      crossTenant: [
        {
          label: "organization id of tenant B in the query is ignored",
          request: (c) => ({
            path: `/v1/reports/gestoria/export?periodYearMonth=2026-03&organizationId=${c.b.orgId}`,
          }),
          expect: 409,
        },
      ],
    });
  });
});
