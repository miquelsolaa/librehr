import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// Employee write paths: EMP-002 profile, EMP-004 sensitive fields, EMP-006
// import, EMP-007 offboarding, ORG-006 / PRD section 8 "RLS tenant isolation
// verified by tests". Only admin holds employee.write and
// employee.read_sensitive, so the manager (on their own report), the report
// (on themselves), the peer and the auditor are all refused.
// Runs on the RLS-bound librehr_app pool.

/** A synthetic DNI with a valid control letter (never a real person's). */
function fakeDni(n: number): string {
  const digits = String(n).padStart(8, "0");
  return digits + "TRWAGMYFPDXBNJZSQVHLCKE"[n % 23];
}

/** A synthetic Spanish IBAN with valid check digits for `bban`. */
function fakeIban(bban: string): string {
  // ISO 13616: BBAN + "ES00" with E=14, S=28; check = 98 - (n mod 97).
  const check = 98n - (BigInt(`${bban}142800`) % 97n);
  return `ES${String(check).padStart(2, "0")}${bban}`;
}

const DNI = fakeDni(48151623);
const IBAN = fakeIban("00491500051234567892");

const DENIED = ["manager", "report", "peer", "auditor"] as const;

describe("employee write authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  // Terminated by the success case, so the shared fixtures stay active.
  let disposableEmployeeId: string;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const [emp] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO employees (organization_id, first_name, last_name, email)
      VALUES (${ctx.a.orgId}, 'Fixture', 'leaver', 'leaver@fixture.invalid')
      RETURNING id`;
    if (!emp) throw new Error("fixture insert failed");
    disposableEmployeeId = emp.id;
    // The report's sensitive fields, set through the API so they are
    // encrypted exactly as in production.
    const res = await ctx.app.request(
      `/v1/employees/${ctx.a.report.employeeId}`,
      {
        method: "PATCH",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify({
          departmentId: ctx.ra.departmentId,
          nationalId: DNI,
          iban: IBAN,
        }),
      },
    );
    if (res.status !== 200) throw new Error(`seed PATCH: ${res.status}`);
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  async function count(query: Promise<{ n: number }[]>): Promise<number> {
    const [row] = await query;
    return row?.n ?? -1;
  }
  const auditRowsFor = (resourceId: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log WHERE resource_id = ${resourceId}`);
  const employeesWithEmail = (email: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM employees WHERE email = ${email}`);
  /** B's report is untouched and nothing was audited about it. */
  const bReportUntouched = async (c: TwoTenantContext) => {
    const [row] = await c.db.sql<{ status: string; phone: string | null }[]>`
      SELECT status, phone FROM employees WHERE id = ${c.b.report.employeeId}`;
    expect(row).toEqual({ status: "active", phone: null });
    expect(await auditRowsFor(c.b.report.employeeId)).toBe(0);
  };

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees",
    path: () => "/v1/employees",
    validBody: (c) => ({
      firstName: "Matrix",
      lastName: "Hire",
      email: `hire-${randomUUID().slice(0, 8)}@fixture.invalid`,
      departmentId: c.ra.departmentId,
      managerId: c.a.manager.employeeId,
      locationId: c.ra.locationId,
    }),
    invalidBody: () => ({ firstName: "Matrix", lastName: "Hire" }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 201,
      assert: (body, c) =>
        expect(body).toMatchObject({ departmentId: c.ra.departmentId }),
    },
    crossTenant: (["departmentId", "managerId", "locationId"] as const).map(
      (field) => {
        const email = `xt-${field.toLowerCase()}@fixture.invalid`;
        return {
          label: `${field} of tenant B`,
          request: (c: TwoTenantContext) => ({
            body: {
              firstName: "Matrix",
              lastName: "Foreign",
              email,
              departmentId: c.ra.departmentId,
              [field]:
                field === "departmentId"
                  ? c.rb.departmentId
                  : field === "managerId"
                    ? c.b.manager.employeeId
                    : c.rb.locationId,
            },
          }),
          verify: async () => {
            expect(await employeesWithEmail(email)).toBe(0);
          },
        };
      },
    ),
  });

  it("audits an admin edit with the field names only, never the values", async () => {
    // ADM-002 (audit finding 82): the seed PATCH changed DNI/NIE and IBAN.
    const rows = await ctx.db.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_log
      WHERE organization_id = ${ctx.a.orgId} AND action = 'employee.update'
        AND resource_id = ${ctx.a.report.employeeId}
      ORDER BY chain_seq LIMIT 1`;
    expect(rows[0]?.metadata).toEqual({
      fields: ["departmentId", "iban", "nationalId"],
    });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(DNI);
    expect(text).not.toContain(IBAN);
  });

  it("POST /v1/employees rejects a DNI with a wrong control letter (422)", async () => {
    const res = await ctx.app.request("/v1/employees", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        firstName: "Matrix",
        lastName: "Bad id",
        email: "bad-id@fixture.invalid",
        departmentId: ctx.ra.departmentId,
        nationalId: `${DNI.slice(0, 8)}A`,
      }),
    });
    expect(res.status).toBe(422);
    expect(await employeesWithEmail("bad-id@fixture.invalid")).toBe(0);
  });

  describeEndpoint(get, {
    method: "PATCH",
    route: "/v1/employees/:id",
    path: (c) => `/v1/employees/${c.a.report.employeeId}`,
    validBody: (c) => ({
      departmentId: c.ra.departmentId,
      preferredName: "Matrix",
    }),
    invalidBody: () => ({ email: "not-an-email" }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) => expect(body).toMatchObject({ preferredName: "Matrix" }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({ path: `/v1/employees/${c.b.report.employeeId}` }),
        verify: bReportUntouched,
      },
      {
        label: "managerId of tenant B",
        request: (c) => ({ body: { managerId: c.b.manager.employeeId } }),
      },
      {
        label: "locationId of tenant B",
        request: (c) => ({ body: { locationId: c.rb.locationId } }),
      },
      {
        label: "departmentId of tenant B",
        request: (c) => ({ body: { departmentId: c.rb.departmentId } }),
      },
    ],
  });

  // EMP-007 / AUTH-004: status changes only through /terminate, which keeps
  // the break-glass guard, the access revocation and the specific audit
  // entry. PATCH must refuse the field, not ignore it.
  it.each(["terminated", "active", "on_leave"])(
    "PATCH /v1/employees/:id refuses status=%s (400) and changes nothing",
    async (status) => {
      const id = ctx.a.report.employeeId;
      const before = await auditRowsFor(id);
      const res = await ctx.app.request(`/v1/employees/${id}`, {
        method: "PATCH",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify({ departmentId: ctx.ra.departmentId, status }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      const [row] = await ctx.db.sql<{ status: string }[]>`
        SELECT status FROM employees WHERE id = ${id}`;
      expect(row?.status).toBe("active");
      expect(await auditRowsFor(id)).toBe(before);
    },
  );

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/:id/terminate",
    path: () => `/v1/employees/${disposableEmployeeId}/terminate`,
    validBody: () => ({
      terminationDate: "2030-01-31",
      terminationReason: "voluntary_resignation",
    }),
    invalidBody: () => ({
      terminationDate: "2030-01-31",
      terminationReason: "fired for being sick",
    }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({
          terminationReason: "voluntary_resignation",
        }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({
          path: `/v1/employees/${c.b.report.employeeId}/terminate`,
        }),
        verify: bReportUntouched,
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/:id/reveal",
    path: (c) => `/v1/employees/${c.a.report.employeeId}/reveal`,
    validBody: () => ({ field: "nationalId" }),
    invalidBody: () => ({ field: "salary" }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toEqual({ field: "nationalId", value: DNI }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({
          path: `/v1/employees/${c.b.report.employeeId}/reveal`,
        }),
        verify: bReportUntouched,
      },
    ],
  });

  it("reveal never returns ciphertext and audits ids only (EMP-004)", async () => {
    const res = await ctx.app.request(
      `/v1/employees/${ctx.a.report.employeeId}/reveal`,
      {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify({ field: "iban" }),
      },
    );
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ field: "iban", value: IBAN });
    const [stored] = await ctx.db.sql<{ n: string; i: string }[]>`
      SELECT national_id_encrypted AS n, iban_encrypted AS i
      FROM employees WHERE id = ${ctx.a.report.employeeId}`;
    for (const envelope of [stored?.n, stored?.i]) {
      const parsed = JSON.parse(envelope ?? "{}") as Record<string, string>;
      expect(parsed["ciphertext"]).toBeTruthy();
      expect(text).not.toContain(parsed["ciphertext"]);
      expect(text).not.toContain(parsed["encryptedDek"]);
    }
    const audits = await ctx.db.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_log
      WHERE action = 'employee.reveal_sensitive'
        AND resource_id = ${ctx.a.report.employeeId}`;
    expect(audits.length).toBeGreaterThan(0);
    for (const { metadata } of audits) {
      const json = JSON.stringify(metadata);
      for (const pii of [DNI, IBAN, ctx.a.report.email])
        expect(json).not.toContain(pii);
    }
  });

  const csv = (dept: string, email: string) =>
    `firstName,lastName,email,department\nMatrix,Import,${email},${dept}`;
  const bImportEmail = "xt-import@fixture.invalid";

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/import",
    path: () => "/v1/employees/import",
    validBody: () => ({
      csvContent: csv(
        `Fixture dept ${ctx.a.orgId.slice(0, 8)}`,
        "dry@fixture.invalid",
      ),
      dryRun: true,
    }),
    invalidBody: () => ({ csvContent: "" }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ valid: true, importedCount: 0 }),
    },
    crossTenant: [
      {
        // Department names resolve in the caller's tenant only, so B's
        // department is unknown: a validation report, nothing written.
        label: "department name of tenant B",
        request: (c) => ({
          body: {
            csvContent: csv(
              `Fixture dept ${c.b.orgId.slice(0, 8)}`,
              bImportEmail,
            ),
            dryRun: false,
          },
        }),
        expect: 200,
        verify: async () => {
          expect(await employeesWithEmail(bImportEmail)).toBe(0);
        },
      },
    ],
  });

  // TIM-010 kiosk badges: assigned by the organization (employee.write), so
  // employees cannot pick their own and no other role may set or clear one.
  const bBadge = async (c: TwoTenantContext) => {
    const [row] = await c.db.sql<{ badge_id: string | null }[]>`
      SELECT badge_id FROM employees WHERE id = ${c.b.report.employeeId}`;
    expect(row?.badge_id ?? null).toBeNull();
    expect(await auditRowsFor(c.b.report.employeeId)).toBe(0);
  };

  describeEndpoint(get, {
    method: "PUT",
    route: "/v1/people/:id/badge",
    path: (c) => `/v1/people/${c.a.report.employeeId}/badge`,
    validBody: () => ({ badgeId: "MTX-0001" }),
    invalidBody: () => ({ badgeId: "x" }),
    malformedJson: true,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) => expect(body).toEqual({ badgeId: "MTX-0001" }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({ path: `/v1/people/${c.b.report.employeeId}/badge` }),
        verify: bBadge,
      },
    ],
  });

  describeEndpoint(get, {
    method: "DELETE",
    route: "/v1/people/:id/badge",
    path: (c) => `/v1/people/${c.a.report.employeeId}/badge`,
    allow: ["admin"],
    deny: DENIED,
    success: {
      status: 200,
      assert: (body) => expect(body).toEqual({ badgeId: null }),
    },
    crossTenant: [
      {
        label: "employee of tenant B",
        request: (c) => ({ path: `/v1/people/${c.b.report.employeeId}/badge` }),
        verify: bBadge,
      },
    ],
  });
});
