import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import type { PendingApprovals } from "@librehr/contracts";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { logger } from "../src/middleware/logger.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { collectNoticeEmails } from "./support/drain-notice-outbox.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// NOT-001 (a, b): a time correction notifies the people who can decide it
// (the same rule as GET /v1/approvals/pending), and an individual document
// notifies only its employee. Neither the correction reason nor the document
// title or category reaches a message, a notice or a log line.
describe("personal notices (NOT-001)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const appUrl = "https://hr.example.invalid";
  const REASON = "ZZ-REASON-4412 medical appointment";
  const DOC_TITLE = "ZZ-TITLE-7731 termination letter";
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  const notices = async (orgId: string, category: string) =>
    db.sql<
      { userId: string; title: string; body: string; link: string | null }[]
    >`
      SELECT user_id AS "userId", title, body, link
      FROM notifications
      WHERE organization_id = ${orgId} AND category = ${category}
    `;

  const submitCorrection = async (who: FixturePerson) => {
    const response = await app.request("/v1/time/corrections", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({
        proposedEventType: "clock_in",
        proposedOccurredAt: "2026-03-02T08:00:00.000Z",
        reason: REASON,
      }),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return response;
  };

  const uploadDocument = async (who: FixturePerson, employeeId: string) => {
    const response = await app.request("/v1/documents", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({
        employeeId,
        title: DOC_TITLE,
        category: "contracts",
        audienceType: "individual",
        filename: "letter.pdf",
        mimeType: "application/pdf",
        fileDataBase64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
      }),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return response;
  };

  async function pending(who: FixturePerson): Promise<PendingApprovals> {
    const res = await app.request("/v1/approvals/pending", {
      headers: as(who),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as PendingApprovals;
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "notices-a");
    b = await seedScopedOrg(db.sql, "notices-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
        b.admin,
      ]),
      rateLimitStore: isolatedRateLimitStore(db.sql),
      mailPort,
      config: { appUrl },
    });
  });

  it("notifies exactly the people who see the correction in their approvals inbox", async () => {
    const res = await submitCorrection(a.report);
    expect(res.status).toBe(201);

    const rows = await notices(a.orgId, "time_correction");
    const notified = rows.map((r) => r.userId).sort();
    const expected = [a.manager, a.admin].map((p) => p.id).sort();
    expect(notified).toEqual(expected);

    // The inbox and the notices agree, for every fixture person.
    for (const who of [a.admin, a.manager, a.report, a.peer, a.auditor]) {
      const inbox = (await pending(who)).timeCorrections.length > 0;
      expect(inbox, who.name).toBe(notified.includes(who.id));
    }
  });

  it("emails the approvers with a link to approvals and no reason text", async () => {
    const recipients = sent.map((m) => m.to).sort();
    expect(recipients).toEqual([a.admin.email, a.manager.email].sort());
    for (const message of sent) {
      expect(message.html).not.toContain("ZZ-REASON");
      expect(message.text ?? "").not.toContain("ZZ-REASON");
      expect(message.html).toContain(`${appUrl}/`);
      expect(message.html).toContain("/approvals");
    }
  });

  it("does not notify or email again when the same correction is replayed", async () => {
    const before = (await notices(a.orgId, "time_correction")).length;
    sent.length = 0;
    const mailBefore = sent.length;
    const res = await submitCorrection(a.report);
    expect(res.status).toBe(200);
    expect((await notices(a.orgId, "time_correction")).length).toBe(before);
    expect(sent.length).toBe(mailBefore);
  });

  it("notifies and emails only the employee of an individual document", async () => {
    sent.length = 0;
    const res = await uploadDocument(a.admin, a.report.employeeId);
    expect(res.status).toBe(201);

    const rows = await notices(a.orgId, "document");
    expect(rows.map((r) => r.userId)).toEqual([a.report.id]);
    expect(rows[0]?.link).toBe("/documents");
    expect(sent.map((m) => m.to)).toEqual([a.report.email]);
    expect(sent[0]?.html).toContain("/documents");
  });

  it("keeps the document title out of the notice, the email and the logs", async () => {
    sent.length = 0;
    const infoSpy = vi.spyOn(logger, "info");
    const errorSpy = vi.spyOn(logger, "error");
    const warnSpy = vi.spyOn(logger, "warn");
    await uploadDocument(a.admin, a.report.employeeId);

    const [notice] = (await notices(a.orgId, "document")).slice(-1);
    expect(JSON.stringify(notice)).not.toContain("ZZ-TITLE");
    const emailed = sent[sent.length - 1];
    expect(JSON.stringify(emailed)).not.toContain("ZZ-TITLE");
    expect(JSON.stringify(emailed)).not.toContain("termination");

    const logged = [
      ...infoSpy.mock.calls,
      ...errorSpy.mock.calls,
      ...warnSpy.mock.calls,
    ]
      .map((args) => JSON.stringify(args))
      .join("\n");
    expect(logged).not.toContain("ZZ-TITLE");
    expect(logged).not.toContain("ZZ-REASON");
  });

  it("gives an unauthorised uploader no document notice and sends no mail", async () => {
    sent.length = 0;
    const before = (await notices(a.orgId, "document")).length;
    const res = await uploadDocument(a.peer, a.report.employeeId);
    expect(res.status).toBe(403);
    expect((await notices(a.orgId, "document")).length).toBe(before);
    expect(sent).toHaveLength(0);
  });

  it("gives a foreign tenant's admin nothing for another tenant's employee", async () => {
    sent.length = 0;
    const before = (await notices(a.orgId, "document")).length;
    const res = await uploadDocument(b.admin, a.report.employeeId);
    expect([403, 404]).toContain(res.status);
    expect((await notices(a.orgId, "document")).length).toBe(before);
    expect(sent).toHaveLength(0);
  });
});
