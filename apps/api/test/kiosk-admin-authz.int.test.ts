import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// TIM-010: kiosk management is interactive admin-only and tenant-scoped.
describe("kiosk management authorization", () => {
  let ctx: TwoTenantContext;
  let invitationA: string;
  let invitationB: string;
  const get = () => ctx;
  const deny = ["manager", "report", "peer", "auditor"] as const;
  const invitation = async (org: string) => {
    const [row] = await ctx.db.sql<{ id: string }[]>`INSERT INTO invitations
      (organization_id, email, role, token, expires_at, access_expires_at)
      VALUES (${org}, 'kiosk-fixture@example.invalid', 'kiosk', ${randomBytes(32).toString("hex")}, now() + interval '1 day', now() + interval '10 days') RETURNING id`;
    if (!row) throw new Error("fixture insert failed");
    return row.id;
  };
  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    await ctx.db
      .sql`UPDATE memberships SET role = 'kiosk' WHERE user_id IN (${ctx.a.auditor.id}, ${ctx.b.auditor.id})`;
    invitationA = await invitation(ctx.a.orgId);
    invitationB = await invitation(ctx.b.orgId);
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });
  describeEndpoint(get, {
    method: "GET",
    route: "/v1/kiosks",
    path: () => "/v1/kiosks",
    allow: ["admin"],
    deny,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toMatchObject({
          items: [expect.objectContaining({ userId: c.a.auditor.id })],
        }),
    },
    crossTenant: [
      {
        label: "list omits foreign auditors and invitations",
        request: () => ({}),
        expect: 200,
      },
    ],
  });
  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/kiosks/:userId/access",
    path: (c) => `/v1/kiosks/${c.a.auditor.id}/access`,
    validBody: () => ({ revoke: true }),
    invalidBody: () => ({ revoke: false }),
    malformedJson: true,
    allow: ["admin"],
    deny,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign auditor",
        request: (c) => ({ path: `/v1/kiosks/${c.b.auditor.id}/access` }),
        verify: async (c) => {
          const [row] = await c.db.sql<
            { active: boolean }[]
          >`SELECT access_expires_at > now() AS active FROM memberships WHERE organization_id = ${c.b.orgId} AND user_id = ${c.b.auditor.id}`;
          expect(row?.active).toBe(true);
        },
      },
    ],
  });
  describeEndpoint(get, {
    method: "DELETE",
    route: "/v1/kiosks/invitations/:id",
    path: () => `/v1/kiosks/invitations/${invitationA}`,
    allow: ["admin"],
    deny,
    success: { status: 200 },
    crossTenant: [
      {
        label: "foreign invitation",
        request: () => ({ path: `/v1/kiosks/invitations/${invitationB}` }),
        verify: async (c) => {
          const rows = await c.db
            .sql`SELECT id FROM invitations WHERE id = ${invitationB} AND expires_at > now()`;
          expect(rows).toHaveLength(1);
        },
      },
    ],
  });
  it("leaves auditor access, invitations and audit unchanged after refused writes", async () => {
    const [local] = await ctx.db.sql<
      { at: Date }[]
    >`SELECT access_expires_at AS at FROM memberships WHERE organization_id = ${ctx.a.orgId} AND user_id = ${ctx.a.auditor.id}`;
    const before = await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`;
    for (const role of deny) {
      const p = await ctx.app.request(`/v1/kiosks/${ctx.a.auditor.id}/access`, {
        method: "PATCH",
        headers: as(ctx.a[role], true),
        body: JSON.stringify({ revoke: true }),
      });
      const d = await ctx.app.request(`/v1/kiosks/invitations/${invitationB}`, {
        method: "DELETE",
        headers: as(ctx.a[role]),
      });
      expect(p.status).toBe(403);
      expect(d.status).toBe(403);
    }
    const p = await ctx.app.request(`/v1/kiosks/${ctx.b.auditor.id}/access`, {
      method: "PATCH",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({ revoke: true }),
    });
    const d = await ctx.app.request(`/v1/kiosks/invitations/${invitationB}`, {
      method: "DELETE",
      headers: as(ctx.a.admin),
    });
    expect(p.status).toBe(404);
    expect(d.status).toBe(404);
    const [after] = await ctx.db.sql<
      { at: Date }[]
    >`SELECT access_expires_at AS at FROM memberships WHERE organization_id = ${ctx.a.orgId} AND user_id = ${ctx.a.auditor.id}`;
    expect(after?.at).toEqual(local?.at);
    expect(
      await ctx.db
        .sql`SELECT id FROM invitations WHERE id = ${invitationB} AND expires_at > now()`,
    ).toHaveLength(1);
    expect(await ctx.db.sql`SELECT id FROM audit_log ORDER BY id`).toEqual(
      before,
    );
  });
});
