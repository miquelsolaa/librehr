import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bootTwoTenantApp,
  describeEndpoint,
  PERSONAS,
  type TwoTenantContext,
} from "./support/authz-matrix.js";

// Org configuration routes: LEA-003 holiday calendars, ORG-005 custom
// fields, ONB-001 checklist templates, ORG-006 / PRD section 8 "RLS tenant
// isolation verified by tests". Runs on the RLS-bound librehr_app pool.

const unknownFieldId = randomUUID();
const crossTenantFieldCode = `cross_${randomUUID().slice(0, 8)}`;
const crossTenantTemplateName = `Cross tenant ${randomUUID().slice(0, 8)}`;

describe("org configuration authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  // Rows that the success cases delete, so the shared fixtures stay intact.
  let disposableHolidayId: string;
  let disposableFieldId: string;
  let visibleFieldId: string;
  let managerFieldId: string;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp();
    const o = ctx.a.orgId;
    const [holiday] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO holidays (organization_id, calendar_id, date, name)
      VALUES (${o}, ${ctx.ra.holidayCalendarId}, '2030-08-15', 'Disposable')
      RETURNING id`;
    const [field] = await ctx.db.sql<{ id: string }[]>`
      INSERT INTO custom_field_definitions (organization_id, name, code, field_type)
      VALUES (${o}, 'Disposable', 'disposable', 'text') RETURNING id`;
    await ctx.db.sql`
      UPDATE custom_field_definitions SET visibility = 'admin'
      WHERE id = ${ctx.ra.customFieldId}`;
    const fields = await ctx.db.sql<{ id: string; visibility: string }[]>`
      INSERT INTO custom_field_definitions (organization_id, name, code, field_type, visibility)
      VALUES (${o}, 'Visible', 'visible', 'text', 'employee'),
             (${o}, 'Manager', 'manager_only', 'text', 'manager')
      RETURNING id, visibility`;
    visibleFieldId = fields.find((row) => row.visibility === "employee")!.id;
    managerFieldId = fields.find((row) => row.visibility === "manager")!.id;
    if (!holiday || !field) throw new Error("fixture insert failed");
    disposableHolidayId = holiday.id;
    disposableFieldId = field.id;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  async function count(
    query: Promise<{ n: number }[]>,
  ): Promise<number | undefined> {
    const [row] = await query;
    return row?.n;
  }
  const calendarsFor = (locationId: string, year: number) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM holiday_calendars
      WHERE location_id = ${locationId} AND year = ${year}`);
  const auditRowsFor = (resourceId: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log WHERE resource_id = ${resourceId}`);
  const ids = (body: unknown) => (body as { id: string }[]).map((r) => r.id);

  describe("holiday calendars (LEA-003)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/calendar/holidays",
      path: (c) =>
        `/v1/calendar/holidays?locationId=${c.ra.locationId}&year=2030`,
      // Every member may read their location's holidays.
      allow: PERSONAS,
      deny: [],
      success: {
        status: 200,
        assert: (body, c) => expect(ids(body)).toContain(c.ra.holidayId),
      },
      crossTenant: [
        {
          label: "location of tenant B",
          request: (c) => ({
            path: `/v1/calendar/holidays?locationId=${c.rb.locationId}&year=2030`,
          }),
        },
      ],
    });

    it("GET holidays rejects a missing locationId with 400", async () => {
      const res = await ctx.app.request("/v1/calendar/holidays", {
        headers: { Authorization: `Bearer ${ctx.a.admin.id}` },
      });
      expect(res.status).toBe(400);
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/calendar/holidays",
      path: () => "/v1/calendar/holidays",
      validBody: (c) => ({
        locationId: c.ra.locationId,
        date: "2031-05-05",
        name: "Matrix holiday",
      }),
      invalidBody: (c) => ({ locationId: c.ra.locationId, date: "May 5" }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) =>
          expect(body).toMatchObject({ date: "2031-05-05", scope: "local" }),
      },
      crossTenant: [
        {
          label: "location of tenant B",
          request: (c) => ({
            body: {
              locationId: c.rb.locationId,
              date: "2031-05-06",
              name: "X",
            },
          }),
          verify: async (c) => {
            expect(await calendarsFor(c.rb.locationId, 2031)).toBe(0);
          },
        },
      ],
    });

    describeEndpoint(get, {
      method: "DELETE",
      route: "/v1/calendar/holidays/:id",
      path: () => `/v1/calendar/holidays/${disposableHolidayId}`,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: { status: 200 },
      crossTenant: [
        {
          label: "holiday of tenant B",
          request: (c) => ({ path: `/v1/calendar/holidays/${c.rb.holidayId}` }),
          verify: async (c) => {
            expect(
              await count(c.db.sql<{ n: number }[]>`
                SELECT count(*)::int AS n FROM holidays
                WHERE id = ${c.rb.holidayId}`),
            ).toBe(1);
          },
        },
      ],
    });

    it("DELETE holiday with a malformed id returns 404", async () => {
      const res = await ctx.app.request("/v1/calendar/holidays/not-a-uuid", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ctx.a.admin.id}` },
      });
      expect(res.status).toBe(404);
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/calendar/seed-statutory",
      path: () => "/v1/calendar/seed-statutory",
      validBody: (c) => ({ locationId: c.ra.locationId, year: 2032 }),
      invalidBody: (c) => ({ locationId: c.ra.locationId, year: 1999 }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body) => {
          const dates = (body as { date: string }[]).map((h) => h.date);
          expect(dates).toContain("2032-01-01");
        },
      },
      crossTenant: [
        {
          // It used to seed B's location with CT/Barcelona defaults.
          label: "location of tenant B",
          request: (c) => ({
            body: { locationId: c.rb.locationId, year: 2033 },
          }),
          verify: async (c) => {
            expect(await calendarsFor(c.rb.locationId, 2033)).toBe(0);
          },
        },
      ],
    });
  });

  describe("custom field definitions (ORG-005)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/custom-fields",
      path: () => "/v1/custom-fields",
      allow: ["admin", "manager", "report", "peer"],
      deny: ["auditor"],
      success: {
        status: 200,
        assert: (body, c, who) => {
          const fieldIds = ids(body);
          expect(fieldIds).toContain(visibleFieldId);
          expect(fieldIds.includes(managerFieldId)).toBe(
            who.role === "admin" || who.role === "manager",
          );
          expect(fieldIds.includes(c.ra.customFieldId)).toBe(
            who.role === "admin",
          );
        },
      },
      crossTenant: [
        { label: "the list omits tenant B", request: () => ({}), expect: 200 },
      ],
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/custom-fields",
      path: () => "/v1/custom-fields",
      validBody: () => ({
        name: "Matrix field",
        code: `matrix_${randomUUID().slice(0, 8)}`,
        fieldType: "text",
      }),
      invalidBody: () => ({ name: "", code: "x", fieldType: "text" }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body, c) =>
          expect(body).toMatchObject({ organizationId: c.a.orgId }),
      },
      // The body references no other row, so no foreign row id can resolve.
      // The only cross-tenant input is an organization id: it must be ignored
      // and the definition must land in tenant A, never in tenant B.
      crossTenant: [
        {
          label: "organization id of tenant B in the body is ignored",
          request: (c) => ({
            body: {
              name: "Cross tenant field",
              code: crossTenantFieldCode,
              fieldType: "text",
              organizationId: c.b.orgId,
            },
          }),
          expect: 201,
          verify: async (c) => {
            expect(
              await c.db.sql<{ organization_id: string }[]>`
                SELECT organization_id FROM custom_field_definitions
                WHERE code = ${crossTenantFieldCode}`,
            ).toEqual([{ organization_id: c.a.orgId }]);
          },
        },
      ],
    });

    describeEndpoint(get, {
      method: "DELETE",
      route: "/v1/custom-fields/:id",
      path: () => `/v1/custom-fields/${disposableFieldId}`,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: { status: 200 },
      crossTenant: [
        {
          label: "definition of tenant B",
          request: (c) => ({ path: `/v1/custom-fields/${c.rb.customFieldId}` }),
          verify: async (c) => {
            expect(
              await count(c.db.sql<{ n: number }[]>`
                SELECT count(*)::int AS n FROM custom_field_definitions
                WHERE id = ${c.rb.customFieldId}`),
            ).toBe(1);
            expect(await auditRowsFor(c.rb.customFieldId)).toBe(0);
          },
        },
        {
          label: "unknown definition id",
          request: () => ({ path: `/v1/custom-fields/${unknownFieldId}` }),
          verify: async () => {
            expect(await auditRowsFor(unknownFieldId)).toBe(0);
          },
        },
      ],
    });

    it("DELETE custom field with a malformed id returns 404", async () => {
      const res = await ctx.app.request("/v1/custom-fields/not-a-uuid", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${ctx.a.admin.id}` },
      });
      expect(res.status).toBe(404);
    });
  });

  describe("checklist templates (ONB-001)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/checklists/templates",
      path: () => "/v1/checklists/templates",
      allow: ["admin", "manager"],
      deny: ["report", "peer", "auditor"],
      success: {
        status: 200,
        assert: (body, c) =>
          expect(ids(body)).toContain(c.ra.checklistTemplateId),
      },
      crossTenant: [
        { label: "the list omits tenant B", request: () => ({}), expect: 200 },
      ],
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/checklists/templates",
      path: () => "/v1/checklists/templates",
      validBody: () => ({
        name: "Matrix onboarding",
        type: "onboarding",
        tasks: [{ title: "Welcome", assignedRole: "manager" }],
      }),
      invalidBody: () => ({ name: "", type: "hiring", tasks: [] }),
      malformedJson: true,
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 201,
        assert: (body, c) =>
          expect(body).toMatchObject({
            organizationId: c.a.orgId,
            type: "onboarding",
          }),
      },
      // The body references no other row, so no foreign row id can resolve.
      // A tenant B organization id in the body must be ignored: the template
      // is written to tenant A and tenant B gains nothing.
      crossTenant: [
        {
          label: "organization id of tenant B in the body is ignored",
          request: (c) => ({
            body: {
              name: crossTenantTemplateName,
              type: "onboarding",
              tasks: [{ title: "Welcome", assignedRole: "manager" }],
              organizationId: c.b.orgId,
            },
          }),
          expect: 201,
          verify: async (c) => {
            expect(
              await c.db.sql<{ organization_id: string }[]>`
                SELECT organization_id FROM checklist_templates
                WHERE name = ${crossTenantTemplateName}`,
            ).toEqual([{ organization_id: c.a.orgId }]);
          },
        },
      ],
    });
  });
});
