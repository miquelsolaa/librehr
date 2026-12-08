import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ADM-003: organization settings (display name, default locale, time zone)
// are edited by administrators only, and every change is audited.
describe("PATCH /v1/org (ADM-003 organization settings)", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/org",
    path: () => "/v1/org",
    validBody: () => ({ name: "Renamed Matrix Org" }),
    invalidBody: () => ({ name: "A", timezone: "Mars/Olympus" }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => {
        expect(body).toMatchObject({ name: "Renamed Matrix Org" });
      },
    },
    crossTenant: [
      {
        label: "a foreign organization id in the body is ignored",
        request: (c) => ({
          body: { name: "Hijacked", organizationId: c.b.orgId },
        }),
        expect: 200,
      },
    ],
  });

  it("refuses an invalid time zone with a validation failure and changes nothing", async () => {
    const before = await ctx.db.sql`
      SELECT timezone FROM organizations WHERE id = ${ctx.a.orgId}`;
    const response = await ctx.app.request("/v1/org", {
      method: "PATCH",
      headers: { ...as(ctx.a.admin), "content-type": "application/json" },
      body: JSON.stringify({ timezone: "+01:00" }),
    });
    expect(response.status).toBe(400);
    const after = await ctx.db.sql`
      SELECT timezone FROM organizations WHERE id = ${ctx.a.orgId}`;
    expect(after).toEqual(before);
  });

  it("writes the change for the caller's organization only, with an audit entry", async () => {
    const bName = await ctx.db.sql`
      SELECT name FROM organizations WHERE id = ${ctx.b.orgId}`;
    expect(bName[0]?.["name"]).not.toBe("Hijacked");

    const audits = await ctx.db.sql`
      SELECT organization_id, actor_id, resource_id, metadata
      FROM audit_log WHERE action = 'org.update'`;
    expect(audits.length).toBeGreaterThan(0);
    for (const row of audits) {
      expect(row["organization_id"]).toBe(ctx.a.orgId);
      expect(row["actor_id"]).toBe(ctx.a.admin.id);
      expect(row["resource_id"]).toBe(ctx.a.orgId);
    }
    expect(JSON.stringify(audits[0]?.["metadata"])).toContain("name");
  });
});
