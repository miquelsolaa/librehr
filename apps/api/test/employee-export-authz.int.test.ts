import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  expectNoLeak,
  tenantMarkers,
  type Persona,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const ROUTE = "/v1/employees/export";
const DENIED = ["report", "peer", "auditor"] as const;

describe("GET /v1/employees/export (EMP-001 directory export)", () => {
  let ctx: TwoTenantContext;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    // A formula-looking name in tenant A exercises the CSV guard end to end.
    await ctx.db.sql`
      UPDATE employees SET first_name = '=HYPERLINK("https://x.example")'
      WHERE id = ${ctx.a.admin.employeeId}`;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  const request = (persona: Persona | null, query = "") =>
    ctx.app.request(`${ROUTE}${query}`, {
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
    const response = await request("admin", "?status=retired");
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain(
      "application/problem+json",
    );
  });

  it("exports the directory for an admin with the list's fields and escapes formulas", async () => {
    const response = await request("admin");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const csv = await response.text();
    const [header, ...rows] = csv.trimEnd().split("\r\n");
    expect(header).toBe(
      "id,first_name,last_name,preferred_name,email,status,department,location,job_title,manager,secondary_memberships",
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(csv).toContain(`"'=HYPERLINK(""https://x.example"")"`);
    expect(csv).not.toMatch(/,=HYPERLINK/);
    expectNoLeak(csv, tenantMarkers(ctx.b, ctx.rb));

    const audits = await ctx.db.sql`
      SELECT organization_id, actor_id, metadata FROM audit_log
      WHERE action = 'employee.directory_export'`;
    expect(audits).toEqual([
      expect.objectContaining({
        organization_id: ctx.a.orgId,
        actor_id: ctx.a.admin.id,
      }),
    ]);
    expect(JSON.stringify(audits[0]?.["metadata"])).not.toContain("HYPERLINK");
  });

  it("applies the list's filters", async () => {
    const response = await request("admin", "?status=terminated");
    expect(response.status).toBe(200);
    const rows = (await response.text()).trimEnd().split("\r\n").slice(1);
    expect(rows).toEqual([]);
  });

  it("ignores a foreign organization id and exports only the caller's tenant", async () => {
    const response = await request("admin", `?organizationId=${ctx.b.orgId}`);
    expect(response.status).toBe(200);
    const csv = await response.text();
    expectNoLeak(csv, tenantMarkers(ctx.b, ctx.rb));
    expect(csv).toContain(ctx.a.admin.email);
  });
});
