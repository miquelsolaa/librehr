import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WorkingWeek } from "@librehr/contracts";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// ORG-001: the organization working-week template is edited by administrators
// through PATCH /v1/org. It is a template only and never changes calculations.
const week = (hours: number): WorkingWeek =>
  [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday,
    hours: weekday <= 5 ? hours : 0,
  }));

describe("PATCH /v1/org working week (ORG-001)", () => {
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
    validBody: () => ({ workingWeek: week(8) }),
    invalidBody: () => ({ workingWeek: week(8).slice(0, 6) }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => {
        expect(body).toMatchObject({ workingWeek: week(8) });
      },
    },
    crossTenant: [
      {
        label: "a foreign organization id in the body is ignored",
        request: (c) => ({
          body: { workingWeek: week(7.5), organizationId: c.b.orgId },
        }),
        expect: 200,
      },
    ],
  });

  it("returns the saved template on GET /v1/org", async () => {
    const saved = week(7.75);
    const patch = await ctx.app.request("/v1/org", {
      method: "PATCH",
      headers: { ...as(ctx.a.admin), "content-type": "application/json" },
      body: JSON.stringify({ workingWeek: saved }),
    });
    expect(patch.status).toBe(200);

    const read = await ctx.app.request("/v1/org", { headers: as(ctx.a.admin) });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ workingWeek: saved });
  });

  it("does not change the other organization's template", async () => {
    const rows = await ctx.db.sql<{ working_week: unknown }[]>`
      SELECT working_week FROM organizations WHERE id = ${ctx.b.orgId}`;
    expect(rows[0]?.["working_week"]).toBeNull();
  });

  it("refuses an out-of-range day with a validation failure and stores nothing", async () => {
    const before = await ctx.db.sql`
      SELECT working_week FROM organizations WHERE id = ${ctx.a.orgId}`;
    const bad = week(8).map((day) =>
      day.weekday === 1 ? { ...day, hours: 24.1 } : day,
    );
    const response = await ctx.app.request("/v1/org", {
      method: "PATCH",
      headers: { ...as(ctx.a.admin), "content-type": "application/json" },
      body: JSON.stringify({ workingWeek: bad }),
    });
    expect([400, 422]).toContain(response.status);
    const after = await ctx.db.sql`
      SELECT working_week FROM organizations WHERE id = ${ctx.a.orgId}`;
    expect(after).toEqual(before);
  });

  it("audits the change with field names only", async () => {
    const audits = await ctx.db.sql`
      SELECT metadata FROM audit_log
      WHERE action = 'org.update' AND organization_id = ${ctx.a.orgId}`;
    expect(audits.length).toBeGreaterThan(0);
    const serialised = JSON.stringify(audits.map((row) => row["metadata"]));
    expect(serialised).toContain("workingWeek");
    expect(serialised).not.toContain("hours");
  });
});
