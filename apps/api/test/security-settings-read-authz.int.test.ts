import { withTenant } from "@librehr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

describe("security settings and audit authorization", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const tenant of [ctx.a, ctx.b]) {
      await withTenant(
        ctx.db.sql,
        { organizationId: tenant.orgId },
        (tx) => tx`
        INSERT INTO audit_log (organization_id, actor_id, action, resource_type, resource_id)
        VALUES (${tenant.orgId}, ${tenant.admin.id}, 'fixture.security.review',
                'employee', ${tenant.report.employeeId})`,
      );
      const linksChecked = tenant === ctx.a ? 41 : 73;
      await withTenant(
        ctx.db.sql,
        { organizationId: tenant.orgId },
        (tx) => tx`
        INSERT INTO audit_log (organization_id, action, resource_type, metadata)
        VALUES (${tenant.orgId}, 'audit.chain_verified', 'audit_chain',
                ${tx.json({ runDate: "2026-12-18", status: "verified", linksChecked, problemCount: 0, problems: {} })})`,
      );
    }
    await ctx.db.sql`
      UPDATE organizations SET auditor_access_max_days = 37
      WHERE id = ${ctx.a.orgId}`;
    await ctx.db.sql`
      UPDATE organizations SET auditor_access_max_days = 59
      WHERE id = ${ctx.b.orgId}`;
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/settings/security",
    path: () => "/v1/settings/security",
    allow: PERSONAS,
    deny: [],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ auditorAccessMaxDays: 37 }),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/settings/security?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/settings/security",
    path: () => "/v1/settings/security",
    validBody: () => ({ auditorAccessMaxDays: 38 }),
    invalidBody: () => ({ auditorAccessMaxDays: 0 }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ auditorAccessMaxDays: 38 }),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/settings/security?organizationId=${c.b.orgId}`,
          body: { auditorAccessMaxDays: 39 },
        }),
        expect: 200,
        verify: async (c) => {
          const [row] = await c.db.sql<{ days: number }[]>`
            SELECT auditor_access_max_days AS days FROM organizations WHERE id = ${c.b.orgId}`;
          expect(row?.days).toBe(59);
        },
      },
    ],
  });

  it("does not return another tenant's audit record by resource id", async () => {
    const response = await ctx.app.request(
      `/v1/audit?resourceId=${ctx.b.report.employeeId}`,
      { headers: as(ctx.a.admin) },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/audit",
    path: () => "/v1/audit",
    allow: ["admin", "auditor"],
    deny: ["manager", "report", "peer"],
    success: {
      status: 200,
      assert: (body, c) => {
        expect(JSON.stringify(body)).toContain(c.a.report.employeeId);
        expect(JSON.stringify(body)).not.toContain(c.b.report.employeeId);
      },
    },
    crossTenant: [
      {
        label: "filtering by another tenant's employee",
        request: (c) => ({
          path: `/v1/audit?resourceId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/audit/chain-status",
    path: () => "/v1/audit/chain-status",
    allow: ["admin", "auditor"],
    deny: ["manager", "report", "peer"],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ lastRun: { linksChecked: 41 } }),
    },
    crossTenant: [
      {
        label: "ignores another organization id",
        request: (c) => ({
          path: `/v1/audit/chain-status?organizationId=${c.b.orgId}`,
        }),
        expect: 200,
      },
    ],
  });
});
