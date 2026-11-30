import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type KnownFailing,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// ORG-003 departments, ORG-006 / PRD section 8 "RLS tenant isolation
// verified by tests". Runs on the RLS-bound librehr_app pool.
const FOREIGN_DEPARTMENT_REFS: KnownFailing = {
  issue: "https://github.com/miquelsolaa/librehr/issues/269",
  reason:
    "POST /org/departments stores another tenant's parentId/leadEmployeeId (201)",
};

describe("departments authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  async function departmentsInA(
    column: "parent_id" | "lead_employee_id",
    id: string,
  ) {
    const rows = await ctx.db.sql`
      SELECT id FROM departments
      WHERE organization_id = ${ctx.a.orgId} AND ${ctx.db.sql(column)} = ${id}`;
    return rows.length;
  }

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/org/departments",
    path: () => "/v1/org/departments",
    // Org structure is readable by every member (org.read).
    allow: ["admin", "manager", "report", "peer", "auditor"],
    deny: [],
    success: {
      status: 200,
      assert: (body, c) => {
        const ids = (body as { id: string }[]).map((d) => d.id);
        expect(ids).toContain(c.ra.departmentId);
      },
    },
    crossTenant: [
      { label: "the list omits tenant B", request: () => ({}), expect: 200 },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/org/departments",
    path: () => "/v1/org/departments",
    validBody: () => ({ name: `Matrix ${randomUUID().slice(0, 8)}` }),
    invalidBody: () => ({ name: "" }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 201,
      assert: (body, c) => {
        expect(body).toMatchObject({ organizationId: c.a.orgId });
      },
    },
    crossTenant: [
      {
        label: "parentId of tenant B",
        request: (c) => ({
          body: { name: "Child", parentId: c.rb.departmentId },
        }),
        verify: async (c) => {
          expect(await departmentsInA("parent_id", c.rb.departmentId)).toBe(0);
        },
        knownFailing: FOREIGN_DEPARTMENT_REFS,
      },
      {
        label: "leadEmployeeId of tenant B",
        request: (c) => ({
          body: { name: "Led", leadEmployeeId: c.b.manager.employeeId },
        }),
        verify: async (c) => {
          expect(
            await departmentsInA("lead_employee_id", c.b.manager.employeeId),
          ).toBe(0);
        },
        knownFailing: FOREIGN_DEPARTMENT_REFS,
      },
    ],
  });

  describeEndpoint(get, {
    method: "PUT",
    route: "/v1/org/departments/:id/coverage",
    path: (c) => `/v1/org/departments/${c.ra.departmentId}/coverage`,
    validBody: () => ({ minPresencePercent: 50 }),
    invalidBody: () => ({ minPresencePercent: 101 }),
    malformedJson: true,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => {
        expect(body).toEqual({ minPresencePercent: 50 });
      },
    },
    crossTenant: [
      {
        label: "department of tenant B",
        request: (c) => ({
          path: `/v1/org/departments/${c.rb.departmentId}/coverage`,
        }),
        verify: async (c) => {
          const [row] = await c.db.sql<{ pct: number | null }[]>`
            SELECT min_presence_percent AS pct FROM departments
            WHERE id = ${c.rb.departmentId}`;
          expect(row?.pct).toBeNull();
          const [audit] = await c.db.sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM audit_log
            WHERE resource_id = ${c.rb.departmentId}`;
          expect(audit?.n).toBe(0);
        },
      },
    ],
  });

  it("PUT coverage rejects a malformed department id with 400", async () => {
    const res = await ctx.app.request(
      "/v1/org/departments/not-a-uuid/coverage",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${ctx.a.admin.id}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ minPresencePercent: 10 }),
      },
    );
    expect(res.status).toBe(400);
  });
});
