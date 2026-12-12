import { beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// NOT-001 follow-up: a retried upload with the same Idempotency-Key returns the
// document that key created. It stores no second file, writes no second audit
// entry and sends no second notice. A key from another tenant never replays
// this tenant's document.
describe("document upload idempotency", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  const upload = (
    who: FixturePerson,
    employeeId: string,
    title: string,
    key?: string,
  ) =>
    app.request("/v1/documents", {
      method: "POST",
      headers: {
        ...as(who, true),
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      body: JSON.stringify({
        employeeId,
        title,
        category: "contracts",
        audienceType: "individual",
        filename: "letter.pdf",
        mimeType: "application/pdf",
        fileDataBase64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64"),
      }),
    });

  const countDocs = async (orgId: string, title: string) =>
    (
      await db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM documents
        WHERE organization_id = ${orgId} AND title = ${title}`
    )[0]?.n ?? 0;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "doc-idem-a");
    b = await seedScopedOrg(db.sql, "doc-idem-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.report, b.admin, b.report]),
      rateLimitStore: isolatedRateLimitStore(db.sql),
      mailPort,
      config: { appUrl: "https://hr.example.invalid" },
    });
  });

  it("returns the first document for a retried key, with one row, one audit entry and one notice", async () => {
    sent.length = 0;
    const key = "upload-key-0001";
    const first = await upload(a.admin, a.report.employeeId, "ZZ-IDEM-1", key);
    expect(first.status).toBe(201);
    const created = (await first.json()) as { id: string };

    const queued = () =>
      withTenant(
        db.sql,
        { organizationId: a.orgId },
        (tx) =>
          tx<
            { recipient: string; payload: unknown }[]
          >`SELECT recipient, payload FROM notice_email_outbox`,
      );
    const afterFirst = await queued();
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]?.recipient).toBe(a.report.email);
    expect(JSON.stringify(afterFirst[0]?.payload)).not.toContain("ZZ-IDEM-1");
    expect(sent).toHaveLength(0);

    const retry = await upload(a.admin, a.report.employeeId, "ZZ-IDEM-1", key);
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { id: string }).id).toBe(created.id);

    expect(await countDocs(a.orgId, "ZZ-IDEM-1")).toBe(1);
    const audits = await db.sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE organization_id = ${a.orgId} AND action = 'document.create'
        AND resource_id = ${created.id}`;
    expect(audits[0]?.n).toBe(1);
    expect(await queued()).toEqual(afterFirst);
    expect(sent).toHaveLength(0);
  });

  it("creates a separate document for a different key", async () => {
    const res = await upload(
      a.admin,
      a.report.employeeId,
      "ZZ-IDEM-2",
      "upload-key-0002",
    );
    expect(res.status).toBe(201);
    expect(await countDocs(a.orgId, "ZZ-IDEM-2")).toBe(1);
  });

  it("keeps creating a document for each upload that sends no key", async () => {
    await upload(a.admin, a.report.employeeId, "ZZ-IDEM-3");
    await upload(a.admin, a.report.employeeId, "ZZ-IDEM-3");
    expect(await countDocs(a.orgId, "ZZ-IDEM-3")).toBe(2);
  });

  it("refuses a malformed key with 400 and stores nothing", async () => {
    const res = await upload(
      a.admin,
      a.report.employeeId,
      "ZZ-IDEM-4",
      "bad key!",
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(
      "INVALID_IDEMPOTENCY_KEY",
    );
    expect(await countDocs(a.orgId, "ZZ-IDEM-4")).toBe(0);
  });

  it("never replays another tenant's document, even with the same key", async () => {
    const key = "shared-key-0001";
    const ours = (await (
      await upload(a.admin, a.report.employeeId, "ZZ-IDEM-5", key)
    ).json()) as { id: string };
    const theirs = await upload(b.admin, b.report.employeeId, "ZZ-IDEM-5", key);
    expect(theirs.status).toBe(201);
    expect(((await theirs.json()) as { id: string }).id).not.toBe(ours.id);
    expect(await countDocs(b.orgId, "ZZ-IDEM-5")).toBe(1);
  });
});
