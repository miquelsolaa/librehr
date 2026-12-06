import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { StoragePort } from "../src/ports/storage.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  expectNoLeak,
  tenantMarkers,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// Document write paths: DOC-001/DOC-002 upload, DOC-004 encrypted storage,
// DOC-005 bulk payslips, DOC-007 templates, ORG-006 / PRD section 8 "RLS
// tenant isolation verified by tests". Only admin holds document.write, so
// the manager, the report, the peer and the auditor are all refused.
// Runs on the RLS-bound librehr_app pool with an in-memory storage port.

/** Counts writes, so a refused upload can be shown to store no blob. */
class MemoryStorage implements StoragePort {
  readonly files = new Map<string, Buffer>();
  async put(key: string, data: Buffer) {
    this.files.set(key, data);
    return key;
  }
  async get(key: string) {
    return this.files.get(key) ?? null;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

const PDF = Buffer.from("%PDF-1.4 fixture").toString("base64");
const DENIED = ["manager", "report", "peer", "auditor"] as const;

describe("document write authorization matrix", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  const storage = new MemoryStorage();
  // Blob count when a cross-tenant request is built, checked in `verify`.
  let blobsBefore = 0;

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({ storagePort: storage });
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  async function count(query: Promise<{ n: number }[]>): Promise<number> {
    const [row] = await query;
    return row?.n ?? -1;
  }
  const documentsIn = (orgId: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM documents WHERE organization_id = ${orgId}`);
  const templatesIn = (orgId: string) =>
    count(ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM document_templates
      WHERE organization_id = ${orgId}`);
  /** Documents anywhere that point at one of tenant B's rows. */
  const documentsReferencingB = (c: TwoTenantContext) =>
    count(c.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM documents
      WHERE employee_id IN (
              SELECT id FROM employees WHERE organization_id = ${c.b.orgId})
         OR target_department_id = ${c.rb.departmentId}
         OR target_location_id = ${c.rb.locationId}`);
  /** Tenant B still holds only its seeded document, nothing points at it. */
  const bDocumentsUntouched = async (c: TwoTenantContext) => {
    expect(await documentsIn(c.b.orgId)).toBe(1);
    expect(await documentsReferencingB(c)).toBe(1);
  };

  describe("upload (DOC-001, DOC-002, DOC-004)", () => {
    const upload = (extra: object) => ({
      title: "Matrix memo",
      category: "contracts",
      filename: "memo.pdf",
      mimeType: "application/pdf",
      fileDataBase64: PDF,
      ...extra,
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/documents",
      path: () => "/v1/documents",
      validBody: (c) => upload({ employeeId: c.a.report.employeeId }),
      invalidBody: () => ({ title: "", category: "contracts" }),
      malformedJson: true,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 201,
        assert: (body, c) =>
          expect(body).toMatchObject({ employeeId: c.a.report.employeeId }),
      },
      crossTenant: [
        {
          label: "employeeId of tenant B",
          extra: (c: TwoTenantContext) => ({
            employeeId: c.b.report.employeeId,
          }),
        },
        {
          label: "targetDepartmentId of tenant B",
          extra: (c: TwoTenantContext) => ({
            audienceType: "department",
            category: "company_policies",
            targetDepartmentId: c.rb.departmentId,
          }),
        },
        {
          label: "targetLocationId of tenant B",
          extra: (c: TwoTenantContext) => ({
            audienceType: "location",
            category: "company_policies",
            targetLocationId: c.rb.locationId,
          }),
        },
      ].map(({ label, extra }) => ({
        label,
        request: (c: TwoTenantContext) => {
          blobsBefore = storage.files.size;
          return { body: upload(extra(c)) };
        },
        verify: async (c: TwoTenantContext) => {
          // Targets are checked before the blob is written.
          expect(storage.files.size).toBe(blobsBefore);
          await bDocumentsUntouched(c);
        },
      })),
    });

    it("stores refused uploads nowhere", async () => {
      const before = storage.files.size;
      const docsBefore = await documentsIn(ctx.a.orgId);
      for (const persona of DENIED) {
        const res = await ctx.app.request("/v1/documents", {
          method: "POST",
          headers: as(ctx.a[persona], true),
          body: JSON.stringify(upload({ employeeId: ctx.a.report.employeeId })),
        });
        expect(res.status).toBe(403);
      }
      expect(storage.files.size).toBe(before);
      expect(await documentsIn(ctx.a.orgId)).toBe(docsBefore);
    });
  });

  describe("bulk payslips (DOC-005)", () => {
    // Matches by "lastName_firstName". Both tenants have a "Fixture report",
    // so a unique match proves tenant B's employees are not candidates.
    const byName = "2030-01_report_fixture.pdf";
    const files = (...names: string[]) =>
      names.map((filename) => ({
        filename,
        fileDataBase64: PDF,
        mimeType: "application/pdf",
      }));
    /** Filename naming tenant B's report by their email local part. */
    const bReportFile = (c: TwoTenantContext) =>
      `2030-01_${c.b.report.email.split("@")[0] ?? ""}.pdf`;

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/documents/payslips/bulk",
      path: () => "/v1/documents/payslips/bulk",
      validBody: () => ({ dryRun: true, files: files(byName) }),
      invalidBody: () => ({ dryRun: true, files: "payslips.zip" }),
      malformedJson: true,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body, c) =>
          expect(body).toMatchObject({
            matchedCount: 1,
            matches: [
              { status: "matched", matchedEmployeeId: c.a.report.employeeId },
            ],
          }),
      },
      crossTenant: [true, false].map((dryRun) => ({
        label: `filename of tenant B's report, dryRun ${dryRun}`,
        request: (c: TwoTenantContext) => ({
          body: { dryRun, files: files(bReportFile(c)) },
        }),
        expect: 200,
        verify: bDocumentsUntouched,
      })),
    });

    it("matches the whole tenant and refuses ambiguity beyond the directory page", async () => {
      await ctx.db.sql`
        INSERT INTO employees (organization_id, first_name, last_name, email)
        SELECT ${ctx.a.orgId}, 'Staff', 'Temporary', 'worker-' || n || '@example.invalid'
        FROM generate_series(1, 100) AS n`;
      const [target] = await ctx.db.sql<{ id: string }[]>`
        INSERT INTO employees (organization_id, first_name, last_name, email)
        VALUES (${ctx.a.orgId}, 'Late', 'Zulu', 'large-roster-match@example.invalid')
        RETURNING id`;
      if (!target) throw new Error("Missing synthetic payroll target");
      await ctx.db.sql`
        INSERT INTO employees (organization_id, first_name, last_name, email)
        VALUES
          (${ctx.a.orgId}, 'Early', 'First', 'shared-local@example.invalid'),
          (${ctx.a.orgId}, 'Late', 'Zulu', 'shared-local@other.invalid')`;

      const batch = files(
        "2030-01_large-roster-match.pdf",
        "2030-01_shared-local.pdf",
        bReportFile(ctx),
      );
      const before = storage.files.size;
      for (const dryRun of [true, false]) {
        const response = await ctx.app.request("/v1/documents/payslips/bulk", {
          method: "POST",
          headers: as(ctx.a.admin, true),
          body: JSON.stringify({ dryRun, files: batch }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          matchedCount: 1,
          unmatchedCount: 2,
          matches: [
            { status: "matched", matchedEmployeeId: target.id },
            { status: "ambiguous", matchedEmployeeId: null },
            { status: "unmatched", matchedEmployeeId: null },
          ],
        });
        expect(storage.files.size).toBe(before + (dryRun ? 0 : 1));
        const rows = await ctx.db.sql`
          SELECT employee_id FROM documents
          WHERE organization_id = ${ctx.a.orgId}
            AND category = 'payslips'
            AND employee_id = ${target.id}`;
        expect(rows).toEqual(dryRun ? [] : [{ employee_id: target.id }]);
      }
      await bDocumentsUntouched(ctx);
    });

    it("never matches tenant B's employees", async () => {
      const res = await ctx.app.request("/v1/documents/payslips/bulk", {
        method: "POST",
        headers: as(ctx.a.admin, true),
        body: JSON.stringify({
          dryRun: false,
          files: files(byName, bReportFile(ctx)),
        }),
      });
      const text = await res.text();
      expect(res.status, text).toBe(200);
      expectNoLeak(text, tenantMarkers(ctx.b, ctx.rb), bReportFile(ctx));
      expect(JSON.parse(text)).toMatchObject({
        totalFiles: 2,
        matchedCount: 1,
        unmatchedCount: 1,
        matches: [
          { status: "matched", matchedEmployeeId: ctx.a.report.employeeId },
          { status: "unmatched", matchedEmployeeId: null },
        ],
      });
      // The matched payslip lands in tenant A, under A's storage prefix.
      const [doc] = await ctx.db.sql<{ organization_id: string }[]>`
        SELECT organization_id FROM documents
        WHERE employee_id = ${ctx.a.report.employeeId} AND category = 'payslips'`;
      expect(doc?.organization_id).toBe(ctx.a.orgId);
      const keys = [...storage.files.keys()].filter((k) =>
        k.includes("/payslips/"),
      );
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) expect(key).toContain(`orgs/${ctx.a.orgId}/`);
      await bDocumentsUntouched(ctx);
    });
  });

  describe("templates (DOC-007)", () => {
    describeEndpoint(get, {
      method: "GET",
      route: "/v1/documents/templates",
      path: () => "/v1/documents/templates",
      allow: ["admin"],
      deny: ["manager", "report", "peer", "auditor"],
      success: {
        status: 200,
        assert: (body, c) =>
          expect((body as { id: string }[]).map((t) => t.id)).toContain(
            c.ra.documentTemplateId,
          ),
      },
      crossTenant: [
        {
          label: "list omits tenant B's templates",
          request: () => ({}),
          expect: 200,
        },
      ],
    });

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/documents/templates",
      path: () => "/v1/documents/templates",
      validBody: () => ({
        name: "Matrix letter",
        category: "contracts",
        content: "Dear {{firstName}}",
      }),
      invalidBody: () => ({ name: "", category: "contracts", content: "" }),
      malformedJson: true,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body, c) =>
          expect(body).toMatchObject({
            name: "Matrix letter",
            createdById: c.a.admin.id,
          }),
      },
      crossTenant: [
        {
          label: "creates in tenant A only",
          request: () => ({}),
          expect: 200,
          verify: async (c) => {
            expect(await templatesIn(c.b.orgId)).toBe(1);
          },
        },
      ],
    });
  });
});
