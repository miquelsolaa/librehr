import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ADM-006 / ADM-007: token and webhook reads use the caller's authorization
// and tenant scope, and do not return stored credential material.
describe("integration credential read authorization", () => {
  let ctx: TwoTenantContext;
  let peerTokenId: string;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const [token] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO personal_access_tokens
        (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${ctx.a.orgId}, ${ctx.a.peer.id}, 'Peer fixture',
        'synthetic-peer-token-hash', 'peer_fixture', ${ctx.db.sql.json(["read"])})
      RETURNING id`;
    if (!token) throw new Error("Missing token fixture");
    peerTokenId = token.id;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/webhooks",
    path: () => "/v1/webhooks",
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body, c) => {
        expect(body).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: c.ra.webhookId }),
          ]),
        );
        expect(JSON.stringify(body)).not.toContain('"secret"');
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({ path: `/v1/webhooks?organizationId=${c.b.orgId}` }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/tokens",
    path: () => "/v1/tokens",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body, c, who) => {
        const text = JSON.stringify(body);
        expect(text).not.toContain("tokenHash");
        expect(text).not.toContain("synthetic-peer-token-hash");
        if (who.id === c.a.admin.id) {
          expect(text).toContain(c.ra.tokenId);
          expect(text).not.toContain(peerTokenId);
        } else if (who.id === c.a.peer.id) {
          expect(text).toContain(peerTokenId);
          expect(text).not.toContain(c.ra.tokenId);
        } else {
          expect(body).toEqual([]);
        }
      },
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({ path: `/v1/tokens?organizationId=${c.b.orgId}` }),
        expect: 200,
      },
    ],
  });

  it("returns A's records and excludes B's records when the request names B", async () => {
    for (const [path, included, excluded] of [
      ["/v1/webhooks", ctx.ra.webhookId, ctx.rb.webhookId],
      ["/v1/tokens", ctx.ra.tokenId, ctx.rb.tokenId],
    ]) {
      const response = await ctx.app.request(
        `${path}?organizationId=${ctx.b.orgId}`,
        { headers: as(ctx.a.admin) },
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain(included);
      expect(text).not.toContain(excluded);
    }
  });
});
