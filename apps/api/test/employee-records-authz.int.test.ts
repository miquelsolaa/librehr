import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as } from "./support/fixture-app.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

const scopedReaders = ["admin", "manager", "report"] as const;
const outsideReadScope = ["peer", "auditor"] as const;
const contactReaders = ["admin", "report"] as const;
const outsideContactScope = ["manager", "peer", "auditor"] as const;
const historyStart = "2030-01-01";
const contactInput = {
  fullName: "Sample second contact",
  relationship: "sibling",
  phonePrimary: "+34000000000",
};

const employeePath = (c: TwoTenantContext) =>
  `/v1/employees/${c.a.report.employeeId}`;
const contactsPath = (c: TwoTenantContext) =>
  `/v1/people/${c.a.report.employeeId}/emergency-contacts`;

function foreignEmployee(suffix = "", prefix = "employees") {
  return {
    label: "employee in another organization",
    request: (c: TwoTenantContext) => ({
      path: `/v1/${prefix}/${c.b.report.employeeId}${suffix}`,
    }),
  };
}

describe("employee record authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    for (const [org, resources] of [
      [ctx.a, ctx.ra],
      [ctx.b, ctx.rb],
    ] as const) {
      await ctx.db.sql`
        INSERT INTO employments (organization_id, employee_id, job_title, start_date, end_date)
        VALUES (${org.orgId}, ${org.report.employeeId}, 'Sample historical role', '2029-01-01', '2029-12-31')
      `;
      await ctx.db.sql`
        INSERT INTO employee_memberships (organization_id, employee_id, department_id, start_date, created_by)
        VALUES (${org.orgId}, ${org.report.employeeId}, ${resources.departmentId}, '2029-01-01', ${org.admin.id})
      `;
      await ctx.db.sql`
        INSERT INTO custom_field_values (organization_id, employee_id, field_definition_id, value)
        VALUES (${org.orgId}, ${org.report.employeeId}, ${resources.customFieldId}, 'Sample initial value')
      `;
      await ctx.db.sql`
        INSERT INTO emergency_contacts (organization_id, employee_id, full_name, relationship, phone_primary)
        VALUES (${org.orgId}, ${org.report.employeeId}, 'Sample emergency contact', 'sibling', '+34000000000')
      `;
    }
    await ctx.db.sql`
      UPDATE employees SET address = 'Sample street'
      WHERE organization_id = ${ctx.a.orgId} AND id = ${ctx.a.report.employeeId}
    `;
  });

  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees",
    path: () => "/v1/employees?pageSize=100",
    allow: ["admin", "manager", "report", "peer"],
    deny: ["auditor"],
    success: {
      status: 200,
      assert: (body, c) => {
        expect(body).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({ id: c.a.report.employeeId }),
          ]),
          total: 5,
        });
        expect(JSON.stringify(body)).not.toContain("Sample street");
      },
    },
    crossTenant: [
      {
        label: "search matching only a foreign employee",
        request: (c) => ({
          path: `/v1/employees?search=${encodeURIComponent(c.b.report.email)}`,
        }),
        expect: 200,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees/:id",
    path: employeePath,
    allow: scopedReaders,
    deny: outsideReadScope,
    success: {
      status: 200,
      assert: (body, c, who) => {
        expect(body).toMatchObject({
          id: c.a.report.employeeId,
          address: who.role === "manager" ? null : "Sample street",
        });
        expect(body).not.toHaveProperty("nationalIdEncrypted");
        expect(body).not.toHaveProperty("ibanEncrypted");
      },
    },
    crossTenant: [foreignEmployee()],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees/:id/dsr-export",
    path: (c) => `${employeePath(c)}/dsr-export`,
    allow: contactReaders,
    deny: outsideContactScope,
    success: {
      status: 200,
      assert: (body, c) => {
        expect(body).toMatchObject({ employee: { id: c.a.report.employeeId } });
        expect(body).not.toHaveProperty("employee.nationalIdEncrypted");
        expect(body).not.toHaveProperty("employee.pinHash");
      },
    },
    crossTenant: [foreignEmployee("/dsr-export")],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees/:id/employment-history",
    path: (c) => `${employeePath(c)}/employment-history`,
    allow: scopedReaders,
    deny: outsideReadScope,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toEqual([
          expect.objectContaining({
            jobTitle: "Sample historical role",
            startDate: "2029-01-01",
          }),
        ]),
    },
    crossTenant: [foreignEmployee("/employment-history")],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/employees/:id/employment-history",
    path: (c) => `${employeePath(c)}/employment-history`,
    validBody: () => ({
      jobTitle: "Sample new role",
      employmentType: "indefinido",
      workingHoursPerWeek: 40,
      startDate: historyStart,
    }),
    invalidBody: () => ({ jobTitle: "", startDate: "2030-02-31" }),
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    success: {
      status: 201,
      assert: (body) => expect(body).toMatchObject({ startDate: historyStart }),
    },
    crossTenant: [
      {
        ...foreignEmployee("/employment-history"),
        verify: async (c) => {
          const rows = await c.db.sql`SELECT 1 FROM employments
          WHERE organization_id = ${c.b.orgId} AND employee_id = ${c.b.report.employeeId}
          AND start_date = ${historyStart}`;
          expect(rows).toEqual([]);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/employees/:id/memberships",
    path: (c) => `${employeePath(c)}/memberships`,
    allow: scopedReaders,
    deny: outsideReadScope,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual([
          expect.objectContaining({
            departmentId: c.ra.departmentId,
            employeeId: c.a.report.employeeId,
          }),
        ]),
    },
    crossTenant: [foreignEmployee("/memberships")],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/people/:id/emergency-contacts",
    path: contactsPath,
    allow: contactReaders,
    deny: outsideContactScope,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual([
          expect.objectContaining({
            employeeId: c.a.report.employeeId,
            fullName: "Sample emergency contact",
          }),
        ]),
    },
    crossTenant: [foreignEmployee("/emergency-contacts", "people")],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/people/:id/emergency-contacts",
    path: contactsPath,
    allow: contactReaders,
    deny: outsideContactScope,
    validBody: () => contactInput,
    invalidBody: () => ({ ...contactInput, phonePrimary: "" }),
    malformedJson: true,
    success: {
      status: 201,
      assert: (body, c) =>
        expect(body).toMatchObject({
          employeeId: c.a.report.employeeId,
          fullName: contactInput.fullName,
        }),
    },
    crossTenant: [
      {
        ...foreignEmployee("/emergency-contacts", "people"),
        verify: async (c) => {
          const rows = await c.db.sql`SELECT full_name FROM emergency_contacts
          WHERE organization_id = ${c.b.orgId} AND employee_id = ${c.b.report.employeeId}`;
          expect(rows).toEqual([{ full_name: "Sample emergency contact" }]);
        },
      },
    ],
  });

  const fieldValuesPath = (c: TwoTenantContext) =>
    `/v1/people/${c.a.report.employeeId}/custom-fields`;

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/people/:id/custom-fields",
    path: fieldValuesPath,
    allow: scopedReaders,
    deny: outsideReadScope,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual([
          expect.objectContaining({
            fieldDefinitionId: c.ra.customFieldId,
            value: "Sample initial value",
          }),
        ]),
    },
    crossTenant: [foreignEmployee("/custom-fields", "people")],
  });

  async function foreignCustomValueUnchanged(c: TwoTenantContext) {
    const rows = await c.db.sql`SELECT value FROM custom_field_values
      WHERE organization_id = ${c.b.orgId} AND employee_id = ${c.b.report.employeeId}
        AND field_definition_id = ${c.rb.customFieldId}`;
    expect(rows).toEqual([{ value: "Sample initial value" }]);
  }

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/people/:id/custom-fields",
    path: fieldValuesPath,
    allow: ["admin"],
    deny: ["manager", "report", "peer", "auditor"],
    validBody: (c) => ({
      fieldDefinitionId: c.ra.customFieldId,
      value: "Sample updated value",
    }),
    invalidBody: () => ({ value: "Missing definition" }),
    malformedJson: true,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toMatchObject({
          fieldDefinitionId: c.ra.customFieldId,
          employeeId: c.a.report.employeeId,
          value: "Sample updated value",
        }),
    },
    crossTenant: [
      {
        ...foreignEmployee("/custom-fields", "people"),
        verify: foreignCustomValueUnchanged,
      },
      {
        label: "field definition in another organization",
        request: (c) => ({
          body: {
            fieldDefinitionId: c.rb.customFieldId,
            value: "Sample updated value",
          },
        }),
        verify: foreignCustomValueUnchanged,
      },
    ],
  });

  describe("DELETE /v1/people/:id/emergency-contacts/:contactId", () => {
    async function fixtureContact(tenant: "a" | "b") {
      const org = ctx[tenant];
      const [row] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO emergency_contacts (organization_id, employee_id, full_name, relationship, phone_primary)
        VALUES (${org.orgId}, ${org.report.employeeId}, 'Sample deletion contact', 'sibling', '+34000000000')
        RETURNING id
      `;
      if (!row) throw new Error("Missing emergency contact fixture");
      return {
        id: row.id,
        path: `/v1/people/${org.report.employeeId}/emergency-contacts/${row.id}`,
      };
    }

    async function exists(id: string) {
      const rows = await ctx.db
        .sql`SELECT 1 FROM emergency_contacts WHERE id = ${id}`;
      return rows.length === 1;
    }

    it("requires a session", async () => {
      const contact = await fixtureContact("a");
      expect(
        (await ctx.app.request(contact.path, { method: "DELETE" })).status,
      ).toBe(401);
      expect(await exists(contact.id)).toBe(true);
    });

    it.each(outsideContactScope)(
      "refuses %s and preserves the contact",
      async (persona) => {
        const contact = await fixtureContact("a");
        const res = await ctx.app.request(contact.path, {
          method: "DELETE",
          headers: as(ctx.a[persona]),
        });
        expect(res.status).toBe(403);
        expect(await exists(contact.id)).toBe(true);
      },
    );

    it.each(contactReaders)(
      "allows %s to delete the contact",
      async (persona) => {
        const contact = await fixtureContact("a");
        const res = await ctx.app.request(contact.path, {
          method: "DELETE",
          headers: as(ctx.a[persona]),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
        expect(await exists(contact.id)).toBe(false);
      },
    );

    it("hides foreign employee and contact identifiers and preserves the row", async () => {
      const contact = await fixtureContact("b");
      for (const path of [contact.path, `${contactsPath(ctx)}/${contact.id}`]) {
        const res = await ctx.app.request(path, {
          method: "DELETE",
          headers: as(ctx.a.admin),
        });
        expect(res.status).toBe(404);
        expect(await res.text()).not.toContain(ctx.b.orgId);
        expect(await exists(contact.id)).toBe(true);
      }
    });
  });
});
