import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DocumentItemSchema } from "@librehr/contracts";
import type { StoragePort } from "../src/ports/storage.js";
import type {
  MalwareScannerPort,
  MalwareScanResult,
} from "../src/ports/malware-scanner.js";
import {
  bootTwoTenantApp,
  describeEndpoint,
  type TwoTenantContext,
} from "./support/authz-matrix.js";
import { as } from "./support/fixture-app.js";

// DOC-001 "replace (versioned)": replacing adds a version and keeps the
// earlier ones; DOC-003 / ADM-002 access to the history; DOC-004 scan.
// Only admin holds organization-scoped document.write, so every other
// persona is refused, the document's owner included (history is HR-only).

class MemoryStorage implements StoragePort {
  readonly files = new Map<string, Buffer>();
  failNextPut = false;
  async put(key: string, data: Buffer) {
    this.files.set(key, data);
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new Error("storage write acknowledgement lost");
    }
    return key;
  }
  async get(key: string) {
    return this.files.get(key) ?? null;
  }
  async delete(key: string) {
    this.files.delete(key);
  }
}

const MARKER = "FAKE-MALWARE-MARKER";
class FakeScanner implements MalwareScannerPort {
  readonly name = "fake";
  async scan(data: Buffer): Promise<MalwareScanResult> {
    return data.includes(MARKER)
      ? { infected: true, signature: "Fake.Test-Signature" }
      : { infected: false };
  }
}

const pdf = (body: string) =>
  Buffer.from(`%PDF-1.7\n%${body}\n`).toString("base64");
const DENIED = ["manager", "report", "peer", "auditor"] as const;

describe("document versions (DOC-001)", () => {
  let ctx: TwoTenantContext;
  const get = () => ctx;
  const storage = new MemoryStorage();
  /** A document of tenant A uploaded through the API, so its files exist. */
  let docId = "";

  const versionsOf = async (documentId: string) => {
    const [row] = await ctx.db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM document_versions
      WHERE document_id = ${documentId}`;
    return row?.n ?? -1;
  };
  const replace = (documentId: string, data: string, filename = "v.pdf") =>
    ctx.app.request(`/v1/documents/${documentId}/versions`, {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        filename,
        mimeType: "application/pdf",
        fileDataBase64: data,
      }),
    });

  beforeAll(async () => {
    ctx = await bootTwoTenantApp({
      storagePort: storage,
      malwareScanner: new FakeScanner(),
    });
    const res = await ctx.app.request("/v1/documents", {
      method: "POST",
      headers: as(ctx.a.admin, true),
      body: JSON.stringify({
        employeeId: ctx.a.report.employeeId,
        title: "Contract",
        category: "contracts",
        filename: "contract-v1.pdf",
        mimeType: "application/pdf",
        fileDataBase64: pdf("version one"),
      }),
    });
    expect(res.status).toBe(201);
    docId = ((await res.json()) as { id: string }).id;
  });
  afterAll(async () => {
    if (ctx) await ctx.db.close();
  });

  describe("matrix", () => {
    let bVersions = 0;
    beforeEach(async () => {
      bVersions = await versionsOf(ctx.rb.documentId);
    });
    const bUntouched = async (c: TwoTenantContext) => {
      expect(await versionsOf(c.rb.documentId)).toBe(bVersions);
    };

    describeEndpoint(get, {
      method: "POST",
      route: "/v1/documents/:id/versions",
      path: (c) => `/v1/documents/${c.ra.documentId}/versions`,
      validBody: () => ({
        filename: "replacement.pdf",
        mimeType: "application/pdf",
        fileDataBase64: pdf("replacement"),
      }),
      invalidBody: () => ({ filename: "", mimeType: "application/pdf" }),
      malformedJson: true,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 201,
        assert: (body, c) => {
          expect(body).toMatchObject({
            id: c.ra.documentId,
            latestFilename: "replacement.pdf",
          });
          expect(body).not.toHaveProperty("latestStorageKey");
        },
      },
      crossTenant: [
        {
          label: "document of tenant B",
          request: (c) => ({
            path: `/v1/documents/${c.rb.documentId}/versions`,
            body: {
              filename: "x.pdf",
              mimeType: "application/pdf",
              fileDataBase64: pdf("cross"),
            },
          }),
          verify: bUntouched,
        },
      ],
    });

    describeEndpoint(get, {
      method: "GET",
      route: "/v1/documents/:id/versions",
      path: () => `/v1/documents/${docId}/versions`,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body) => {
          expect(Array.isArray(body)).toBe(true);
          expect(JSON.stringify(body)).not.toContain("storageKey");
        },
      },
      crossTenant: [
        {
          label: "document of tenant B",
          request: (c) => ({
            path: `/v1/documents/${c.rb.documentId}/versions`,
          }),
        },
      ],
    });

    describeEndpoint(get, {
      method: "GET",
      route: "/v1/documents/:id/versions/:versionNumber/download",
      path: () => `/v1/documents/${docId}/versions/1/download`,
      allow: ["admin"],
      deny: DENIED,
      success: {
        status: 200,
        assert: (body) =>
          expect(body).toMatchObject({
            versionNumber: 1,
            fileDataBase64: pdf("version one"),
          }),
      },
      crossTenant: [
        {
          label: "document of tenant B",
          request: (c) => ({
            path: `/v1/documents/${c.rb.documentId}/versions/1/download`,
          }),
        },
      ],
    });
  });

  describe("replace workflow", () => {
    it("adds a version, serves it as latest and keeps the earlier one", async () => {
      const before = await versionsOf(docId);
      const res = await replace(docId, pdf("version two"), "contract-v2.pdf");
      expect(res.status).toBe(201);
      const body = (await res.json()) as { latestVersionNumber: number };
      expect(body.latestVersionNumber).toBe(before + 1);

      const latest = await ctx.app.request(`/v1/documents/${docId}/download`, {
        headers: as(ctx.a.report),
      });
      expect(latest.status).toBe(200);
      expect(await latest.json()).toMatchObject({
        filename: "contract-v2.pdf",
        fileDataBase64: pdf("version two"),
      });

      const first = await ctx.app.request(
        `/v1/documents/${docId}/versions/1/download`,
        { headers: as(ctx.a.admin) },
      );
      expect(await first.json()).toMatchObject({
        filename: "contract-v1.pdf",
        fileDataBase64: pdf("version one"),
      });

      const history = await ctx.app.request(`/v1/documents/${docId}/versions`, {
        headers: as(ctx.a.admin),
      });
      const versions = (await history.json()) as {
        versionNumber: number;
        filename: string;
      }[];
      expect(versions.map((v) => v.versionNumber)).toEqual(
        [...Array(before + 1).keys()].map((i) => before + 1 - i),
      );
      expect(versions.at(-1)?.filename).toBe("contract-v1.pdf");
    });

    it("audits the new version with ids and numbers only", async () => {
      const [entry] = await ctx.db.sql<{ metadata: Record<string, unknown> }[]>`
        SELECT metadata FROM audit_log
        WHERE action = 'document.version_create' AND resource_id = ${docId}
        ORDER BY created_at DESC LIMIT 1`;
      expect(entry?.metadata).toMatchObject({
        employeeId: ctx.a.report.employeeId,
        category: "contracts",
      });
      expect(JSON.stringify(entry?.metadata)).not.toContain("contract-v");
    });

    it("removes an unreferenced object when storage reports a failed write", async () => {
      const before = await versionsOf(docId);
      const blobs = storage.files.size;
      storage.failNextPut = true;
      const res = await replace(docId, pdf("partial write"));
      expect(res.status).toBe(500);
      expect(await versionsOf(docId)).toBe(before);
      expect(storage.files.size).toBe(blobs);
    });

    it("serializes concurrent replacements into distinct versions", async () => {
      const before = await versionsOf(docId);
      const results = await Promise.all([
        replace(docId, pdf("parallel one")),
        replace(docId, pdf("parallel two")),
      ]);
      expect(results.map((res) => res.status)).toEqual([201, 201]);
      const rows = await Promise.all(
        results.map(async (res) => DocumentItemSchema.parse(await res.json())),
      );
      expect(
        rows.map((row) => row.latestVersionNumber).sort((a, b) => a - b),
      ).toEqual([before + 1, before + 2]);
      expect(await versionsOf(docId)).toBe(before + 2);
    });

    it("answers 404 for an unknown version number", async () => {
      const res = await ctx.app.request(
        `/v1/documents/${docId}/versions/999/download`,
        { headers: as(ctx.a.admin) },
      );
      expect(res.status).toBe(404);
    });

    it("refuses a flagged replacement and keeps the versions", async () => {
      const before = await versionsOf(docId);
      const blobs = storage.files.size;
      const res = await replace(docId, pdf(`v3 ${MARKER}`));
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: "MALWARE_DETECTED" });
      expect(await versionsOf(docId)).toBe(before);
      expect(storage.files.size).toBe(blobs);
    });

    it("refuses a file of the wrong type with 415", async () => {
      const res = await replace(
        docId,
        Buffer.from("<html></html>").toString("base64"),
      );
      expect(res.status).toBe(415);
    });

    it("answers 404 for a soft-deleted document", async () => {
      const del = await ctx.app.request(`/v1/documents/${ctx.ra.documentId}`, {
        method: "DELETE",
        headers: as(ctx.a.admin),
      });
      expect(del.status).toBe(200);
      const blobs = storage.files.size;
      const res = await replace(ctx.ra.documentId, pdf("after delete"));
      expect(res.status).toBe(404);
      expect(storage.files.size).toBe(blobs);
    });
  });
});
