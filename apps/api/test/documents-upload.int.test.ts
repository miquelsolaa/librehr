import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import {
  BULK_PAYSLIP_MAX_FILES,
  DOCUMENT_MAX_FILE_BYTES,
} from "@librehr/contracts";
import { createApp } from "../src/app.js";
import type { StoragePort } from "../src/ports/storage.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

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

const PDF = Buffer.from("%PDF-1.7\n%fixture\n").toString("base64");
const HTML = Buffer.from("<!doctype html><script>x()</script>").toString(
  "base64",
);
const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
]).toString("base64");

// DOC-004 sniffed MIME and strict base64, DOC-005 bounded bulk payslips.
describe("document upload validation (DOC-004, DOC-005)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const storage = new MemoryStorage();

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "upl-a");
    b = await seedScopedOrg(db.sql, "upl-b");
    app = createApp({
      sql: await db.appSql(),
      storagePort: storage,
      authPort: fixtureAuthPort([a.admin, a.report, b.admin]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  const counts = async () => {
    const [row] = await db.sql<{ docs: number; audits: number }[]>`
      SELECT (SELECT count(*)::int FROM documents) AS docs,
             (SELECT count(*)::int FROM audit_log) AS audits`;
    return { ...row, files: storage.files.size };
  };

  const storedVersion = async (documentId: string) => {
    const [row] = await db.sql<{ mime_type: string; size_bytes: number }[]>`
      SELECT mime_type, size_bytes FROM document_versions
      WHERE document_id = ${documentId}`;
    return row;
  };

  const upload = (who: FixturePerson | null, file: Record<string, string>) =>
    app.request("/v1/documents", {
      method: "POST",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify({
        employeeId: a.report.employeeId,
        title: "Contract",
        category: "contracts",
        filename: "contract.pdf",
        mimeType: "application/pdf",
        fileDataBase64: PDF,
        ...file,
      }),
    });

  describe("POST /v1/documents", () => {
    it("stores a valid PDF under its sniffed, canonical type", async () => {
      const res = await upload(a.admin, { mimeType: "application/x-pdf" });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      expect(await storedVersion(id)).toEqual({
        mime_type: "application/pdf",
        size_bytes: Buffer.from(PDF, "base64").length,
      });
    });

    it("refuses HTML declared as PDF with 415 and writes nothing", async () => {
      const before = await counts();
      const res = await upload(a.admin, { fileDataBase64: HTML });
      expect(res.status).toBe(415);
      expect(res.headers.get("Content-Type")).toContain(
        "application/problem+json",
      );
      expect(await res.json()).toMatchObject({
        code: "UNSUPPORTED_MEDIA_TYPE",
      });
      expect(await counts()).toEqual(before);
    });

    it("refuses a PNG declared as PDF with 415", async () => {
      const res = await upload(a.admin, { fileDataBase64: PNG });
      expect(res.status).toBe(415);
    });

    it("refuses an unsupported declared type with 415", async () => {
      const res = await upload(a.admin, { mimeType: "image/svg+xml" });
      expect(res.status).toBe(415);
      expect(await res.json()).toMatchObject({
        code: "UNSUPPORTED_MEDIA_TYPE",
      });
    });

    it("refuses non-canonical base64 with 400 INVALID_BASE64", async () => {
      const before = await counts();
      const res = await upload(a.admin, { fileDataBase64: `${PDF}!!!!` });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "INVALID_BASE64" });
      expect(await counts()).toEqual(before);
    });

    it("refuses a file just over 15 MiB with 400 FILE_VALIDATION_ERROR", async () => {
      const before = await counts();
      // Canonical base64 for 15 MiB + 1 byte: under the body limit, over
      // the file limit, so the size check (not the schema) answers.
      const oversized = Buffer.alloc(DOCUMENT_MAX_FILE_BYTES + 1).toString(
        "base64",
      );
      const res = await upload(a.admin, { fileDataBase64: oversized });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "FILE_VALIDATION_ERROR",
      });
      expect(await counts()).toEqual(before);
    });

    // Known gap: POST /v1/documents does not check employeeId against the
    // tenant yet. Owned by sec-authz in
    // https://github.com/miquelsolaa/librehr/pull/246; when that lands this
    // starts failing and the `.fails` marker must be removed.
    it.fails(
      "refuses another tenant's employeeId (404/403, nothing written)",
      async () => {
        const before = await counts();
        const res = await upload(a.admin, { employeeId: b.report.employeeId });
        expect([403, 404]).toContain(res.status);
        expect(await counts()).toEqual(before);
      },
    );

    it("keeps 401 for anonymous and 403 for employees", async () => {
      expect((await upload(null, {})).status).toBe(401);
      expect((await upload(a.report, {})).status).toBe(403);
    });
  });

  describe("POST /v1/documents/payslips/bulk", () => {
    const fileFor = (who: FixturePerson, period: string, data = PDF) => ({
      filename: `nomina_${who.email.split("@")[0]}_${period}.pdf`,
      mimeType: "application/pdf",
      fileDataBase64: data,
    });
    const bulk = (who: FixturePerson | null, body: Record<string, unknown>) =>
      app.request("/v1/documents/payslips/bulk", {
        method: "POST",
        headers: who ? as(who, true) : { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    it("refuses more than the maximum file count with 422", async () => {
      const files = Array.from({ length: BULK_PAYSLIP_MAX_FILES + 1 }, () =>
        fileFor(a.report, "2026-01"),
      );
      const res = await bulk(a.admin, { files, dryRun: true });
      expect(res.status).toBe(422);
    });

    it("reports a file with a bad type as rejected and stores only valid ones", async () => {
      const before = await counts();
      const res = await bulk(a.admin, {
        dryRun: false,
        files: [
          fileFor(a.report, "2026-05"),
          fileFor(a.report, "2026-06", HTML),
          fileFor(a.report, "2026-07", "not base64!"),
        ],
      });
      expect(res.status).toBe(200);
      const report = (await res.json()) as {
        matchedCount: number;
        unmatchedCount: number;
        matches: { status: string; error?: string }[];
      };
      expect(report.matchedCount).toBe(1);
      expect(report.unmatchedCount).toBe(2);
      expect(report.matches.map((m) => m.status)).toEqual([
        "matched",
        "rejected",
        "rejected",
      ]);
      const after = await counts();
      expect(after.docs).toBe((before.docs ?? 0) + 1);
      expect(after.files).toBe(before.files + 1);
      const [stored] = await db.sql<{ mime_type: string }[]>`
        SELECT mime_type FROM document_versions
        ORDER BY created_at DESC LIMIT 1`;
      expect(stored?.mime_type).toBe("application/pdf");
    });

    it("lists rejected files in a dry run without writing", async () => {
      const before = await counts();
      const res = await bulk(a.admin, {
        dryRun: true,
        files: [fileFor(a.report, "2026-08", PNG)],
      });
      expect(res.status).toBe(200);
      const report = (await res.json()) as { matches: { status: string }[] };
      expect(report.matches[0]?.status).toBe("rejected");
      expect(await counts()).toEqual(before);
    });

    it("does not match another tenant's employee", async () => {
      const res = await bulk(a.admin, {
        dryRun: true,
        files: [fileFor(b.report, "2026-05")],
      });
      const report = (await res.json()) as { matches: { status: string }[] };
      expect(report.matches[0]?.status).toBe("unmatched");
    });

    it("keeps 401 for anonymous and 403 for employees", async () => {
      expect((await bulk(null, { files: [] })).status).toBe(401);
      expect((await bulk(a.report, { files: [] })).status).toBe(403);
    });
  });
});
