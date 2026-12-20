import { beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import type { StoragePort } from "../src/ports/storage.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { collectNoticeEmails } from "./support/drain-notice-outbox.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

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

// NOT-001 (b), DOC-005, DOC-007: documents created by a bulk payslip upload
// or saved from a template notify their employee like a single upload does,
// once per employee per batch, in the app and by email.
describe("document notices for batch-created documents", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const appUrl = "https://hr.example.invalid";
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  const notified = async (orgId: string) =>
    (
      await db.sql<{ userId: string }[]>`
        SELECT user_id AS "userId" FROM notifications
        WHERE organization_id = ${orgId} AND category = 'document'
        ORDER BY created_at, user_id`
    ).map((r) => r.userId);

  const payslip = (who: FixturePerson, period: string) => ({
    filename: `nomina_${who.email.split("@")[0]}_${period}.pdf`,
    mimeType: "application/pdf",
    fileDataBase64: PDF,
  });
  const bulk = async (who: FixturePerson, body: Record<string, unknown>) => {
    const res = await app.request("/v1/documents/payslips/bulk", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return res;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "batch-notices-a");
    b = await seedScopedOrg(db.sql, "batch-notices-b");
    app = createApp({
      sql: await db.appSql(),
      storagePort: new MemoryStorage(),
      authPort: fixtureAuthPort([a.admin, a.report, a.peer, b.admin]),
      rateLimitStore: isolatedRateLimitStore(db.sql),
      mailPort,
      config: { appUrl },
    });
  });

  it("bulk payslips: one notice and one email per employee", async () => {
    sent.length = 0;
    const res = await bulk(a.admin, {
      dryRun: false,
      files: [
        payslip(a.report, "2026-01"),
        payslip(a.report, "2026-02"),
        payslip(a.peer, "2026-01"),
      ],
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { matchedCount: number }).matchedCount).toBe(
      3,
    );
    expect((await notified(a.orgId)).sort()).toEqual(
      [a.report.id, a.peer.id].sort(),
    );
    expect(sent.map((m) => m.to).sort()).toEqual(
      [a.report.email, a.peer.email].sort(),
    );
    for (const message of sent) {
      expect(message.html).toContain(appUrl);
      expect(message.html).toContain("/documents");
      // The period or category of the payslip is not part of the message.
      expect(JSON.stringify(message)).not.toContain("2026-0");
    }
  });

  it("bulk payslips: a dry run and a refused caller notify nobody", async () => {
    const before = (await notified(a.orgId)).length;
    sent.length = 0;
    const dry = await bulk(a.admin, {
      dryRun: true,
      files: [payslip(a.report, "2026-03")],
    });
    expect(dry.status).toBe(200);
    const refused = await bulk(a.report, {
      dryRun: false,
      files: [payslip(a.report, "2026-04")],
    });
    expect(refused.status).toBe(403);
    const foreign = await bulk(b.admin, {
      dryRun: false,
      files: [payslip(a.report, "2026-05")],
    });
    expect(foreign.status).toBe(200);
    expect((await notified(a.orgId)).length).toBe(before);
    expect(await notified(b.orgId)).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("template render saved as a document notifies its employee", async () => {
    const tpl = await app.request("/v1/documents/templates", {
      method: "POST",
      headers: as(a.admin, true),
      body: JSON.stringify({
        name: "Certificate",
        category: "certificates",
        content: "Certifies {{employee.name}}",
      }),
    });
    const { id } = (await tpl.json()) as { id: string };
    const render = (saveAsDocument: boolean) =>
      app.request(`/v1/documents/templates/${id}/render`, {
        method: "POST",
        headers: as(a.admin, true),
        body: JSON.stringify({
          employeeId: a.report.employeeId,
          saveAsDocument,
        }),
      });

    const before = await notified(a.orgId);
    sent.length = 0;
    // A preview stores nothing and tells nobody.
    expect((await render(false)).status).toBe(200);
    await collectNoticeEmails(db.sql, a.orgId, sent);
    expect(await notified(a.orgId)).toEqual(before);

    const saved = await render(true);
    expect(saved.status).toBe(200);
    expect(await saved.json()).toHaveProperty("documentId");
    await collectNoticeEmails(db.sql, a.orgId, sent);
    expect((await notified(a.orgId)).length).toBe(before.length + 1);
    expect((await notified(a.orgId)).at(-1)).toBe(a.report.id);
    expect(sent.map((m) => m.to)).toEqual([a.report.email]);
  });
});
