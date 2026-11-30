import { afterAll, beforeAll, describe, expect } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// Self-service writes on a person: EMP-005 contact data and TIM-010 kiosk
// PIN, ORG-006 / PRD section 8 "RLS tenant isolation verified by tests".
// The employee may change their own record and admin anyone's; the manager
// (on their own report), a peer and the auditor may not.
// Runs on the RLS-bound librehr_app pool.

describe("people self-service authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  /** B's report is unchanged and no audit row (in any org) refers to it. */
  const bReportUntouched = async (c: TwoTenantContext) => {
    const [row] = await c.db.sql<
      { phone: string | null; pinHash: string | null }[]
    >`
      SELECT phone, pin_hash AS "pinHash" FROM employees
      WHERE id = ${c.b.report.employeeId}`;
    expect(row).toEqual({ phone: null, pinHash: null });
    const [audit] = await c.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE resource_id = ${c.b.report.employeeId}`;
    expect(audit?.n).toBe(0);
  };

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/people/:id/self-service",
    path: (c) => `/v1/people/${c.a.report.employeeId}/self-service`,
    validBody: () => ({ phone: "+34 600 000 001" }),
    invalidBody: () => ({ phone: 600000001 }),
    malformedJson: true,
    allow: ["admin", "report"],
    deny: ["manager", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toMatchObject({
          id: c.a.report.employeeId,
          phone: "+34 600 000 001",
        }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({
          path: `/v1/people/${c.b.report.employeeId}/self-service`,
        }),
        verify: bReportUntouched,
      },
    ],
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/people/:id/pin",
    path: (c) => `/v1/people/${c.a.report.employeeId}/pin`,
    validBody: () => ({ pin: "4821" }),
    invalidBody: () => ({ pin: "12" }),
    malformedJson: true,
    allow: ["admin", "report"],
    deny: ["manager", "peer", "auditor"],
    success: {
      status: 200,
      assert: (body) => expect(body).toEqual({ success: true }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({ path: `/v1/people/${c.b.report.employeeId}/pin` }),
        verify: bReportUntouched,
      },
    ],
  });
});
