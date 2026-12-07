import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashBearerToken } from "@librehr/db";
import type { OutboundSender } from "../src/lib/outbound-request.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ADM-006: tenant-scoped tokens and webhooks, without DNS or network access.
describe("token and webhook write authorization", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  const denied = ["manager", "report", "peer", "auditor"] as const;
  const resolveHost = vi.fn(async () => ["93.184.216.35"]);
  const sendWebhook = vi.fn<OutboundSender>(async () => ({ status: 200 }));
  const payload = {
    name: "Matrix hook",
    url: "https://hooks.example.invalid/path",
    events: ["employee.created"],
    enabled: true,
  };
  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      config: { nodeEnv: "test", resolveHost, sendWebhook },
    });
    for (const person of PERSONAS.map((p) => ctx.a[p])) {
      await ctx.db
        .sql`INSERT INTO sessions (user_id, token, expires_at, organization_id)
        VALUES (${person.id}, ${hashBearerToken(person.id)}, now() + interval '1 hour', ${ctx.a.orgId})`;
    }
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/tokens",
    path: () => "/v1/tokens",
    validBody: () => ({ name: `matrix-${randomUUID()}`, scopes: ["read"] }),
    invalidBody: () => ({ name: "bad", scopes: ["invalid"] }),
    malformedJson: true,
    allow: PERSONAS,
    deny: [],
    success: { status: 201 },
    crossTenant: [
      {
        label: "created token stays in caller's tenant",
        request: () => ({}),
        expect: 201,
        verify: async (c) => {
          const rows = await c.db.sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM personal_access_tokens WHERE organization_id = ${c.b.orgId}`;
          expect(rows[0]?.n).toBe(1);
        },
      },
    ],
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/webhooks",
    path: () => "/v1/webhooks",
    validBody: () => payload,
    invalidBody: () => ({ name: "bad" }),
    malformedJson: true,
    allow: ["admin"],
    deny: denied,
    success: { status: 201 },
    crossTenant: [
      {
        label: "create is scoped to caller's tenant",
        request: () => ({}),
        expect: 201,
        verify: async (c) => {
          const rows = await c.db.sql<
            { n: number }[]
          >`SELECT count(*)::int AS n FROM webhooks WHERE organization_id = ${c.b.orgId}`;
          expect(rows[0]?.n).toBe(1);
        },
      },
    ],
  });
  describeEndpoint(get, {
    method: "POST",
    route: "/v1/webhooks/:id/test",
    path: (c) => `/v1/webhooks/${c.ra.webhookId}/test`,
    allow: ["admin"],
    deny: denied,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign webhook",
        request: (c) => ({ path: `/v1/webhooks/${c.rb.webhookId}/test` }),
      },
    ],
  });

  it("refuses webhook create and test without DNS, delivery, writes or audit", async () => {
    const beforeHooks = await ctx.db
      .sql`SELECT id, last_delivery_status, last_delivered_at FROM webhooks ORDER BY id`;
    const beforeAudits = await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`;
    resolveHost.mockClear();
    sendWebhook.mockClear();
    for (const role of denied) {
      const create = await ctx.app.request("/v1/webhooks", {
        method: "POST",
        headers: as(ctx.a[role], true),
        body: JSON.stringify(payload),
      });
      expect(create.status).toBe(403);
      const test = await ctx.app.request(
        `/v1/webhooks/${ctx.ra.webhookId}/test`,
        { method: "POST", headers: as(ctx.a[role]) },
      );
      expect(test.status).toBe(403);
    }
    const foreign = await ctx.app.request(
      `/v1/webhooks/${ctx.rb.webhookId}/test`,
      { method: "POST", headers: as(ctx.a.admin) },
    );
    const missing = await ctx.app.request(`/v1/webhooks/${randomUUID()}/test`, {
      method: "POST",
      headers: as(ctx.a.admin),
    });
    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(await foreign.json()).toMatchObject({ code: "WEBHOOK_NOT_FOUND" });
    expect(await missing.json()).toMatchObject({ code: "WEBHOOK_NOT_FOUND" });
    expect(resolveHost).not.toHaveBeenCalled();
    expect(sendWebhook).not.toHaveBeenCalled();
    expect(
      await ctx.db
        .sql`SELECT id, last_delivery_status, last_delivered_at FROM webhooks ORDER BY id`,
    ).toEqual(beforeHooks);
    expect(await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`).toEqual(
      beforeAudits,
    );
  });

  it("refuses PAT token management without creating, deleting or auditing a token", async () => {
    const raw = `lhr_${randomBytes(32).toString("hex")}`;
    await ctx.db
      .sql`INSERT INTO personal_access_tokens (organization_id, user_id, name, token_hash, prefix, scopes)
      VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'fixture', ${hashBearerToken(raw)}, 'lhr_test', '["admin"]'::jsonb)`;
    const tokens = await ctx.db
      .sql`SELECT id FROM personal_access_tokens ORDER BY id`;
    const audits = await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`;
    for (const [method, path] of [
      ["POST", "/v1/tokens"],
      ["DELETE", `/v1/tokens/${ctx.ra.tokenId}`],
    ] as const) {
      const res = await ctx.app.request(path, {
        method,
        headers: {
          Authorization: `Bearer ${raw}`,
          "Content-Type": "application/json",
        },
        ...(method === "POST"
          ? { body: JSON.stringify({ name: "denied", scopes: ["read"] }) }
          : {}),
      });
      expect(res.status).toBe(403);
    }
    expect(
      await ctx.db.sql`SELECT id FROM personal_access_tokens ORDER BY id`,
    ).toEqual(tokens);
    expect(await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`).toEqual(
      audits,
    );
  });
});
