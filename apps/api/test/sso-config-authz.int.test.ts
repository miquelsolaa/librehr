import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashBearerToken } from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";

// AUTH-004: organization configuration requires an interactive administrator.
function configSuite(edition: "community" | "business") {
  describe(`${edition} SSO configuration authorization`, () => {
    let ctx: TwoTenantContext;
    let foreignBefore: unknown;
    let foreignAuditBefore: unknown;
    const get = () => ctx;
    const deny = ["manager", "report", "peer", "auditor"] as const;
    beforeAll(async () => {
      ctx = await bootTwoTenantApp(
        edition === "business" ? businessEdition() : {},
      );
      await ctx.db.sql`INSERT INTO sso_configurations
        (organization_id, provider, client_id, client_secret, issuer_url, enabled, enforce_sso, allowed_domains)
        VALUES (${ctx.a.orgId}, 'generic_oidc', 'fixture-a', 'fixture-secret-a', 'https://a.example.invalid', false, false, ${ctx.db.sql.json(["a.example.invalid"])}),
               (${ctx.b.orgId}, 'generic_oidc', 'fixture-b', 'fixture-secret-b', 'https://b.example.invalid', true, true, ${ctx.db.sql.json(["b.example.invalid"])})`;
      foreignBefore = await ctx.db
        .sql`SELECT * FROM sso_configurations WHERE organization_id = ${ctx.b.orgId}`;
      foreignAuditBefore = await ctx.db
        .sql`SELECT id FROM audit_log WHERE organization_id = ${ctx.b.orgId} ORDER BY id`;
    });
    afterAll(async () => {
      if (ctx) await ctx.db.close();
    });
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/sso/config",
      path: () => "/v1/sso/config",
      allow: ["admin"],
      deny,
      success: {
        status: 200,
        assert: (body, c) =>
          expect(body).toMatchObject({
            organizationId: c.a.orgId,
            clientId: "fixture-a",
          }),
      },
      crossTenant: [
        {
          label: "omits foreign configuration and secret",
          request: () => ({}),
          expect: 200,
          verify: async (c) => {
            expect(
              await c.db
                .sql`SELECT * FROM sso_configurations WHERE organization_id = ${c.b.orgId}`,
            ).toEqual(foreignBefore);
            expect(
              await c.db
                .sql`SELECT id FROM audit_log WHERE organization_id = ${c.b.orgId} ORDER BY id`,
            ).toEqual(foreignAuditBefore);
          },
        },
      ],
    });
    it("does not reveal stored secrets to an administrator", async () => {
      const res = await ctx.app.request("/v1/sso/config", {
        headers: { Authorization: `Bearer ${ctx.a.admin.id}` },
      });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(text).not.toContain("fixture-secret-a");
      expect(text).not.toContain("fixture-secret-b");
      expect(text).not.toContain("fixture-b");
      expect(text).not.toContain("b.example.invalid");
    });
    it("refuses an administrator PAT and leaves both configurations and audit unchanged", async () => {
      const token = `lhr_${randomBytes(32).toString("hex")}`;
      await ctx.db
        .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
        VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'fixture', ${hashBearerToken(token)}, 'lhr_test', '["admin"]'::jsonb)`;
      const me = await ctx.app.request("/v1/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(me.status).toBe(200);
      const before = await ctx.db
        .sql`SELECT organization_id, client_id, enabled FROM sso_configurations ORDER BY organization_id`;
      const audit = await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`;
      const requests =
        edition === "business"
          ? ([
              ["GET", "/v1/sso/config"],
              ["POST", "/v1/sso/config"],
            ] as const)
          : ([
              ["GET", "/v1/sso/config"],
              ["POST", "/v1/sso/config/disable"],
            ] as const);
      for (const [method, path] of requests) {
        const res = await ctx.app.request(path, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          ...(method === "POST" && edition === "business"
            ? { body: "{}" }
            : {}),
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          code: "TOKEN_SCOPE_INSUFFICIENT",
        });
      }
      expect(
        await ctx.db
          .sql`SELECT organization_id, client_id, enabled FROM sso_configurations ORDER BY organization_id`,
      ).toEqual(before);
      expect(await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`).toEqual(
        audit,
      );
    });
    if (edition === "community") {
      describeEndpoint(get, {
        method: "POST",
        route: "/v1/sso/config/disable",
        path: () => "/v1/sso/config/disable",
        allow: ["admin"],
        deny,
        success: { status: 200 },
        crossTenant: [
          {
            label: "ignores a foreign organization query",
            request: (c) => ({
              path: `/v1/sso/config/disable?organizationId=${c.b.orgId}`,
            }),
            expect: 200,
            verify: async (c) => {
              expect(
                await c.db
                  .sql`SELECT * FROM sso_configurations WHERE organization_id = ${c.b.orgId}`,
              ).toEqual(foreignBefore);
              expect(
                await c.db
                  .sql`SELECT id FROM audit_log WHERE organization_id = ${c.b.orgId} ORDER BY id`,
              ).toEqual(foreignAuditBefore);
            },
          },
        ],
      });
    } else {
      describeEndpoint(get, {
        method: "POST",
        route: "/v1/sso/config",
        path: () => "/v1/sso/config",
        validBody: () => ({
          provider: "generic_oidc",
          clientId: "fixture-a",
          issuerUrl: "https://a.example.invalid",
          enabled: false,
          allowedDomains: ["a.example.invalid"],
        }),
        invalidBody: () => ({ provider: "generic_oidc", clientId: "" }),
        malformedJson: true,
        allow: ["admin"],
        deny,
        success: { status: 200 },
        crossTenant: [
          {
            label: "ignores foreign organization in input",
            request: (c) => ({
              body: {
                provider: "generic_oidc",
                clientId: "fixture-a",
                issuerUrl: "https://a.example.invalid",
                enabled: false,
                allowedDomains: ["a.example.invalid"],
                organizationId: c.b.orgId,
              },
            }),
            expect: 200,
            verify: async (c) => {
              expect(
                await c.db
                  .sql`SELECT * FROM sso_configurations WHERE organization_id = ${c.b.orgId}`,
              ).toEqual(foreignBefore);
              expect(
                await c.db
                  .sql`SELECT id FROM audit_log WHERE organization_id = ${c.b.orgId} ORDER BY id`,
              ).toEqual(foreignAuditBefore);
            },
          },
        ],
      });
    }
  });
}
configSuite("community");
if (hasBusinessEdition) configSuite("business");
