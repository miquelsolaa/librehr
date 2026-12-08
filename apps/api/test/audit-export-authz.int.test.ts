import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  expectNoLeak,
  tenantMarkers,
  type Persona,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// GET /v1/audit grants audit.read to the admin and the auditor roles, so the
// export follows the same rule rather than an admin-only one.
const DENIED = ["manager", "report", "peer"] as const;

describe("GET /v1/audit/export (ADM-002 audit export)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    await ctx.db.sql`
      INSERT INTO audit_log (organization_id, actor_id, action, resource_type, resource_id, metadata)
      VALUES (${ctx.a.orgId}, ${ctx.a.admin.id}, 'fixture.event', 'employee', ${ctx.ra.departmentId}, '{"note":"fixture"}')`;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  const request = (persona: Persona | null, query = "") =>
    ctx.app.request(`/v1/audit/export${query}`, {
      headers: persona ? as(ctx.a[persona]) : {},
    });

  it("requires authentication", async () => {
    expect((await request(null)).status).toBe(401);
  });

  it.each(DENIED)("refuses the export to %s", async (persona) => {
    const response = await request(persona);
    expect(response.status).toBe(403);
    expectNoLeak(await response.text(), tenantMarkers(ctx.b, ctx.rb));
  });

  it("returns 400 for an invalid filter", async () => {
    const response = await request("admin", "?limit=0");
    expect(response.status).toBe(400);
  });

  it("exports the filtered log for an admin and audits the export with ids only", async () => {
    const response = await request(
      "admin",
      `?resourceType=employee&resourceId=${ctx.ra.departmentId}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const csv = await response.text();
    const [header, ...rows] = csv.trimEnd().split("\r\n");
    expect(header).toBe(
      "id,created_at,actor_id,action,resource_type,resource_id,metadata",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("fixture.event");
    expectNoLeak(csv, tenantMarkers(ctx.b, ctx.rb));

    const exported = await ctx.db.sql`
      SELECT organization_id, actor_id, metadata FROM audit_log
      WHERE action = 'audit.export'`;
    expect(exported).toEqual([
      expect.objectContaining({
        organization_id: ctx.a.orgId,
        actor_id: ctx.a.admin.id,
        metadata: expect.objectContaining({
          rowCount: 1,
          resourceId: ctx.ra.departmentId,
        }),
      }),
    ]);
    expect(JSON.stringify(exported[0]?.["metadata"])).not.toContain("fixture");
  });

  it("exports only the caller's organization when the query names another one", async () => {
    const response = await request("admin", `?organizationId=${ctx.b.orgId}`);
    expect(response.status).toBe(200);
    const csv = await response.text();
    expectNoLeak(csv, tenantMarkers(ctx.b, ctx.rb));
    expect(csv).toContain(ctx.a.admin.id);
  });
});
