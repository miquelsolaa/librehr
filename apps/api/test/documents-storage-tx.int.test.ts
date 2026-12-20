import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import type { StoragePort } from "../src/ports/storage.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

const PDF = Buffer.from("%PDF-1.4 fixture").toString("base64");

// DOC-001/DOC-005/DOC-007: files are encrypted and stored before the database
// transaction opens, so no pooled connection waits on storage I/O, and a
// failed metadata insert removes what was stored. ADM-002: document audit
// entries carry ids and the category, never titles or filenames.
describe("documents: storage outside the transaction", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;

  /** Storage that records whether a transaction was open during each put. */
  class ProbeStorage implements StoragePort {
    readonly files = new Map<string, Buffer>();
    openTransactionsDuringPut: number[] = [];
    beforePut: ((key: string, call: number) => Promise<void>) | null = null;
    private calls = 0;

    async put(key: string, data: Buffer) {
      const call = ++this.calls;
      const [row] = await db.sql<{ open: number }[]>`
        SELECT COUNT(*)::int AS open FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND state LIKE 'idle in transaction%'`;
      this.openTransactionsDuringPut.push(row?.open ?? -1);
      if (this.beforePut) await this.beforePut(key, call);
      this.files.set(key, data);
      return key;
    }
    async get(key: string) {
      return this.files.get(key) ?? null;
    }
    async delete(key: string) {
      this.files.delete(key);
    }
    reset() {
      this.files.clear();
      this.openTransactionsDuringPut = [];
      this.beforePut = null;
      this.calls = 0;
    }
  }
  const storage = new ProbeStorage();

  const post = (path: string, who: FixturePerson, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });
  const upload = (body: Record<string, unknown>) =>
    post("/v1/documents", a.admin, {
      filename: "file.pdf",
      mimeType: "application/pdf",
      fileDataBase64: PDF,
      ...body,
    });
  const documentCount = async () => {
    const [row] = await db.sql<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM documents WHERE organization_id = ${a.orgId}`;
    return row?.n ?? -1;
  };
  const payslip = (who: FixturePerson, period: string) => ({
    filename: `nomina_${who.email.split("@")[0]}_${period}.pdf`,
    mimeType: "application/pdf",
    fileDataBase64: PDF,
  });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "docs-tx-a");
    app = createApp({
      sql: await db.appSql(),
      storagePort: storage,
      authPort: fixtureAuthPort([a.admin, a.report, a.peer]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });
  beforeEach(() => storage.reset());

  it("upload: stores the file with no transaction open", async () => {
    const res = await upload({
      employeeId: a.report.employeeId,
      title: "Contract",
      category: "contracts",
    });
    expect(res.status).toBe(201);
    expect(storage.openTransactionsDuringPut).toEqual([0]);
    expect(storage.files.size).toBe(1);
  });

  it("upload: an unknown target is refused before anything is stored", async () => {
    const res = await upload({
      title: "Memo",
      category: "company_policies",
      audienceType: "department",
      targetDepartmentId: "00000000-0000-4000-8000-00000000dead",
    });
    expect(res.status).toBe(404);
    expect(storage.openTransactionsDuringPut).toEqual([]);
    expect(storage.files.size).toBe(0);
  });

  it("upload: a failed metadata insert removes the stored file", async () => {
    const [department] = await db.sql<{ id: string }[]>`
      INSERT INTO departments (organization_id, name)
      VALUES (${a.orgId}, 'Short-lived department') RETURNING id`;
    // The target disappears while the file is being stored.
    storage.beforePut = async () => {
      await db.sql`DELETE FROM departments WHERE id = ${department!.id}`;
    };
    const before = await documentCount();
    const res = await upload({
      title: "Memo",
      category: "company_policies",
      audienceType: "department",
      targetDepartmentId: department!.id,
    });
    expect(res.status).toBe(404);
    expect(storage.files.size).toBe(0);
    expect(await documentCount()).toBe(before);
  });

  it("upload: the audit entry has ids and the category, no title or filename", async () => {
    const res = await upload({
      employeeId: a.report.employeeId,
      title: "Sick leave certificate of a named person",
      category: "certificates",
      filename: "named-person-sick-leave.pdf",
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const [entry] = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE action = 'document.create' AND resource_id = ${id}`;
    expect(entry?.metadata).toEqual({
      employeeId: a.report.employeeId,
      category: "certificates",
    });
  });

  it("template: the audit entry does not carry the template name", async () => {
    const res = await post("/v1/documents/templates", a.admin, {
      name: "Warning letter for a named person",
      category: "other",
      content: "Dear {{employee.name}}",
    });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const [entry] = await db.sql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE action = 'document_template.created' AND resource_id = ${id}`;
    expect(entry?.metadata).toEqual({ category: "other" });
  });

  it("bulk payslips: stores every file with no transaction open", async () => {
    const res = await post("/v1/documents/payslips/bulk", a.admin, {
      dryRun: false,
      files: [payslip(a.report, "2026-01"), payslip(a.peer, "2026-01")],
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { matchedCount: number }).matchedCount).toBe(
      2,
    );
    expect(storage.openTransactionsDuringPut).toEqual([0, 0]);
    expect(storage.files.size).toBe(2);
  });

  it("bulk payslips: a storage failure leaves no file and no document", async () => {
    storage.beforePut = async (_key, call) => {
      if (call === 2) throw new Error("storage unavailable");
    };
    const before = await documentCount();
    const res = await post("/v1/documents/payslips/bulk", a.admin, {
      dryRun: false,
      files: [payslip(a.report, "2026-02"), payslip(a.peer, "2026-02")],
    });
    expect(res.status).toBe(500);
    expect(storage.files.size).toBe(0);
    expect(await documentCount()).toBe(before);
  });

  it("template render: stores the generated document with no transaction open", async () => {
    const tpl = await post("/v1/documents/templates", a.admin, {
      name: "Certificate",
      category: "certificates",
      content: "Certifies {{employee.name}}",
    });
    const { id: templateId } = (await tpl.json()) as { id: string };
    const res = await post(
      `/v1/documents/templates/${templateId}/render`,
      a.admin,
      { employeeId: a.report.employeeId, saveAsDocument: true },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { documentId?: string };
    expect(body.documentId).toBeTruthy();
    expect(storage.openTransactionsDuringPut).toEqual([0]);
    expect(storage.files.size).toBe(1);
  });

  it("new version: stores the file with no transaction open", async () => {
    const created = await upload({
      employeeId: a.report.employeeId,
      title: "Contract",
      category: "contracts",
    });
    const { id } = (await created.json()) as { id: string };
    storage.reset();
    const res = await post(`/v1/documents/${id}/versions`, a.admin, {
      filename: "contract-v2.pdf",
      mimeType: "application/pdf",
      fileDataBase64: PDF,
    });
    expect(res.status).toBe(201);
    expect(storage.openTransactionsDuringPut).toEqual([0]);
    expect(storage.files.size).toBe(1);
  });

  it("new version: a file over 1 MiB gets the upload body limit (DOC-001)", async () => {
    const created = await upload({
      employeeId: a.report.employeeId,
      title: "Scanned contract",
      category: "contracts",
    });
    const { id } = (await created.json()) as { id: string };
    const scan = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.alloc(2 * 1024 * 1024, 0x20),
    ]);
    const res = await post(`/v1/documents/${id}/versions`, a.admin, {
      filename: "contract-scan.pdf",
      mimeType: "application/pdf",
      fileDataBase64: scan.toString("base64"),
    });
    expect(res.status).toBe(201);
    expect((await res.json()) as { latestVersion?: number }).toMatchObject({
      id,
    });
  });

  it("new version: a failed metadata insert removes the stored file", async () => {
    const created = await upload({
      employeeId: a.report.employeeId,
      title: "Contract",
      category: "contracts",
    });
    const { id } = (await created.json()) as { id: string };
    storage.reset();
    // The document is deleted while the new file is being stored.
    storage.beforePut = async () => {
      await db.sql`UPDATE documents SET deleted_at = now() WHERE id = ${id}`;
    };
    const res = await post(`/v1/documents/${id}/versions`, a.admin, {
      filename: "contract-v2.pdf",
      mimeType: "application/pdf",
      fileDataBase64: PDF,
    });
    expect(res.status).toBe(404);
    expect(storage.files.size).toBe(0);
  });
});
