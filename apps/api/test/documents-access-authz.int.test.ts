import { afterAll, beforeAll, describe, expect } from "vitest";
import { z } from "zod";
import { DocumentItemSchema } from "@librehr/contracts";
import type { StoragePort } from "../src/ports/storage.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

const NON_ADMIN = ["manager", "report", "peer", "auditor"] as const;
const OUTSIDE_FOLDER = ["manager", "peer", "auditor"] as const;
const PDF = Buffer.from("%PDF-1.4 fixture").toString("base64");

describe("document and template access (DOC-001, DOC-003, DOC-006, DOC-007)", () => {
  let ctx: TwoTenantContext;
  let uploadedId: string;
  const get = () => ctx;

  beforeAll(async () => {
    const blobs = new Map<string, Buffer>();
    const storage: StoragePort = {
      async put(key, data) {
        blobs.set(key, data);
        return key;
      },
      async get(key) {
        return blobs.get(key) ?? null;
      },
      async delete(key) {
        blobs.delete(key);
      },
    };
    ctx = await bootTwoTenantApp({ storagePort: storage });

    const upload = await ctx.app.request("/v1/documents", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        employeeId: ctx.a.report.employeeId,
        title: "Access matrix contract",
        category: "contracts",
        filename: "contract.pdf",
        mimeType: "application/pdf",
        fileDataBase64: PDF,
      }),
    });
    expect(upload.status).toBe(201);
    uploadedId = DocumentItemSchema.parse(await upload.json()).id;

    // A second receipt makes filtering by viewer observable.
    await ctx.db.sql`
      INSERT INTO document_acknowledgements
        (organization_id, document_id, employee_id)
      VALUES
        (${ctx.a.orgId}, ${uploadedId}, ${ctx.a.report.employeeId}),
        (${ctx.a.orgId}, ${uploadedId}, ${ctx.a.peer.employeeId})`;
    await ctx.db.sql`
      UPDATE document_templates SET content = 'Hello {{employee.email}}'
      WHERE id IN (${ctx.ra.documentTemplateId}, ${ctx.rb.documentTemplateId})`;
  });

  afterAll(async () => {
    await ctx?.db.close();
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/documents",
    path: (c) => `/v1/documents?employeeId=${c.a.report.employeeId}`,
    allow: ["admin", "report"],
    deny: OUTSIDE_FOLDER,
    success: {
      status: 200,
      assert: (body, c) => {
        const docs = z.array(DocumentItemSchema).parse(body);
        expect(docs.map((doc) => doc.id)).toContain(uploadedId);
        expect(
          docs.every((doc) => doc.employeeId === c.a.report.employeeId),
        ).toBe(true);
      },
    },
    crossTenant: [
      {
        label: "foreign folder filtered by an administrator",
        request: (c) => ({
          path: `/v1/documents?employeeId=${c.b.report.employeeId}`,
        }),
        expect: 200,
      },
      {
        label: "foreign folder requested by an employee",
        request: (c) => ({
          path: `/v1/documents?employeeId=${c.b.report.employeeId}`,
        }),
        as: "report",
        expect: 403,
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/documents/:id/download",
    path: () => `/v1/documents/${uploadedId}/download`,
    allow: ["admin", "report"],
    deny: OUTSIDE_FOLDER,
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({ id: uploadedId, fileDataBase64: PDF }),
    },
    crossTenant: [
      {
        label: "foreign document download",
        request: (c) => ({ path: `/v1/documents/${c.rb.documentId}/download` }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/documents/:id/acknowledge",
    path: (c) => `/v1/documents/${c.ra.documentId}/acknowledge`,
    allow: ["report"],
    deny: ["admin", ...OUTSIDE_FOLDER],
    success: {
      status: 200,
      assert: (body) =>
        expect(body).toMatchObject({
          success: true,
          acknowledgedAt: expect.any(String),
        }),
    },
    crossTenant: [
      {
        label: "foreign document acknowledgement",
        as: "report",
        request: (c) => ({
          path: `/v1/documents/${c.rb.documentId}/acknowledge`,
        }),
        verify: async (c) => {
          expect(
            await c.db.sql`
            SELECT id FROM document_acknowledgements
            WHERE document_id = ${c.rb.documentId}`,
          ).toEqual([]);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "GET",
    route: "/v1/documents/:id/acknowledgements",
    path: () => `/v1/documents/${uploadedId}/acknowledgements`,
    allow: ["admin", "report"],
    deny: OUTSIDE_FOLDER,
    success: {
      status: 200,
      assert: (body, c, who) => {
        const receipts = z
          .array(z.object({ employeeId: z.guid() }))
          .parse(body);
        const expected =
          who.id === c.a.admin.id
            ? [c.a.report.employeeId, c.a.peer.employeeId]
            : [who.employeeId];
        expect(receipts.map((receipt) => receipt.employeeId).sort()).toEqual(
          expected.sort(),
        );
      },
    },
    crossTenant: [
      {
        label: "foreign document receipts",
        request: (c) => ({
          path: `/v1/documents/${c.rb.documentId}/acknowledgements`,
        }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "DELETE",
    route: "/v1/documents/:id",
    path: (c) => `/v1/documents/${c.ra.documentId}`,
    allow: ["admin"],
    deny: NON_ADMIN,
    success: {
      status: 200,
      assert: (body) => expect(body).toEqual({ success: true }),
    },
    crossTenant: [
      {
        label: "foreign document deletion",
        request: (c) => ({ path: `/v1/documents/${c.rb.documentId}` }),
        verify: async (c) => {
          const rows = await c.db.sql`
            SELECT deleted_at FROM documents WHERE id = ${c.rb.documentId}`;
          expect(rows).toEqual([{ deleted_at: null }]);
        },
      },
    ],
  });

  describeEndpoint(get, {
    method: "POST",
    route: "/v1/documents/templates/:id/render",
    path: (c) => `/v1/documents/templates/${c.ra.documentTemplateId}/render`,
    validBody: (c) => ({ employeeId: c.a.report.employeeId }),
    invalidBody: () => ({ employeeId: "invalid" }),
    malformedJson: true,
    allow: ["admin"],
    deny: NON_ADMIN,
    success: {
      status: 200,
      assert: (body, c) =>
        expect(body).toEqual({ renderedContent: `Hello ${c.a.report.email}` }),
    },
    crossTenant: [
      {
        label: "foreign template",
        request: (c) => ({
          path: `/v1/documents/templates/${c.rb.documentTemplateId}/render`,
        }),
      },
      {
        label: "foreign employee as a merge target",
        request: (c) => ({ body: { employeeId: c.b.report.employeeId } }),
      },
    ],
  });

  describeEndpoint(get, {
    method: "DELETE",
    route: "/v1/documents/templates/:id",
    path: (c) => `/v1/documents/templates/${c.ra.documentTemplateId}`,
    allow: ["admin"],
    deny: NON_ADMIN,
    success: {
      status: 200,
      assert: (body) => expect(body).toEqual({ success: true }),
    },
    crossTenant: [
      {
        label: "idempotent deletion of a foreign template leaves it intact",
        request: (c) => ({
          path: `/v1/documents/templates/${c.rb.documentTemplateId}`,
        }),
        expect: 200,
        verify: async (c) => {
          const rows = await c.db.sql`
            SELECT id FROM document_templates WHERE id = ${c.rb.documentTemplateId}`;
          expect(rows).toEqual([{ id: c.rb.documentTemplateId }]);
        },
      },
    ],
  });
});
