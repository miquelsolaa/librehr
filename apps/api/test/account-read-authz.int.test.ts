import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS } from "@librehr/contracts";
import { TokenRepository } from "@librehr/db";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  PERSONAS,
  tenantMarkers,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import {
  businessEdition,
  hasBusinessEdition,
} from "./support/business-edition.js";
import { as } from "./support/fixture-app.js";

// AUTH-001 and LIC-001: both resources describe the authenticated account;
// neither accepts an organization selector from the query string.
describe("account read authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  beforeAll(async () => {
    ctx = await bootTwoTenantApp(businessEdition());
  }, 60000);
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/me",
    path: () => "/v1/me",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        expect(body).toMatchObject({
          user: {
            id: who.id,
            email: who.email,
            role: who.role,
            organizationId: c.a.orgId,
          },
          organization: { id: c.a.orgId, name: c.a.orgName, slug: c.a.orgSlug },
          permissions: (ROLE_PERMISSIONS[who.role] ?? []).map(
            (p) => p.permission,
          ),
        });
      },
    },
    crossTenant: [
      {
        label: "ignores another organization selector",
        request: (c) => ({ path: `/v1/me?organizationId=${c.b.orgId}` }),
        expect: 200,
      },
    ],
  });
  describeEndpoint(get, {
    method: "GET",
    route: "/v1/edition",
    path: () => "/v1/edition",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, _c, who) => {
        if (hasBusinessEdition) {
          expect(body).toMatchObject({
            edition: "business",
            licenseStatus: "valid",
            features: ["sso"],
          });
          if (who.role === "admin")
            expect(body).toMatchObject({
              licensee: "Test Licensee",
              expiresAt: "2099-01-01T00:00:00.000Z",
            });
          else {
            expect(body).not.toHaveProperty("licensee");
            expect(body).not.toHaveProperty("expiresAt");
          }
        } else {
          expect(body).toEqual({
            edition: "community",
            licenseStatus: "absent",
            features: [],
          });
        }
      },
    },
    crossTenant: [
      {
        label: "ignores another organization selector",
        request: (c) => ({ path: `/v1/edition?organizationId=${c.b.orgId}` }),
        expect: 200,
      },
    ],
  });

  it("returns each tenant's own identity and role for every persona", async () => {
    for (const [own, other, otherResources] of [
      [ctx.a, ctx.b, ctx.rb],
      [ctx.b, ctx.a, ctx.ra],
    ] as const) {
      for (const role of PERSONAS) {
        const who = own[role];
        const res = await ctx.app.request(
          `/v1/me?organizationId=${other.orgId}`,
          { headers: as(who) },
        );
        expect(res.status).toBe(200);
        const text = await res.text();
        expectNoLeak(text, tenantMarkers(other, otherResources));
        expect(JSON.parse(text)).toMatchObject({
          user: { id: who.id, organizationId: own.orgId, role: who.role },
          organization: { id: own.orgId },
          permissions: (ROLE_PERMISSIONS[who.role] ?? []).map(
            (p) => p.permission,
          ),
        });
      }
    }
  });

  it.each(["read", "write", "admin"] as const)(
    "accepts an actual %s PAT for both account reads with the holder's permissions",
    async (scope) => {
      for (const person of [ctx.a.admin, ctx.a.report, ctx.b.auditor]) {
        const token = `lhr_test_${randomUUID()}`;
        await ctx.db
          .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes) VALUES (${person.organizationId}, ${person.id}, 'Account matrix', ${TokenRepository.hashToken(token)}, 'lhr_test', ${ctx.db.sql.json([scope])})`;
        const headers = { Authorization: `Bearer ${token}` };
        const me = await ctx.app.request("/v1/me", { headers });
        expect(me.status).toBe(200);
        expect(await me.json()).toMatchObject({
          user: {
            id: person.id,
            role: person.role,
            organizationId: person.organizationId,
          },
          permissions: (ROLE_PERMISSIONS[person.role] ?? []).map(
            (p) => p.permission,
          ),
        });
        const edition = await ctx.app.request("/v1/edition", { headers });
        expect(edition.status).toBe(200);
        const body = await edition.json();
        if (person.role !== "admin") {
          expect(body).not.toHaveProperty("licensee");
          expect(body).not.toHaveProperty("expiresAt");
        }
      }
    },
  );

  it("refuses an actual PAT without a recognized scope", async () => {
    const token = `lhr_test_${randomUUID()}`;
    await ctx.db
      .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes) VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'Empty scope fixture', ${TokenRepository.hashToken(token)}, 'lhr_test', ${ctx.db.sql.json([])})`;
    for (const path of ["/v1/me", "/v1/edition"]) {
      const res = await ctx.app.request(path, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "TOKEN_SCOPE_INSUFFICIENT",
      });
    }
  });
});
