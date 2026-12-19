import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { withTenant } from "@librehr/db";
import { dispatchNoticeEmails } from "../src/queues/notice-email.dispatch.js";

const DOCUMENT = {
  template: "document",
  appUrl: "https://example.invalid",
  locale: "en",
};

function spyLogger() {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    ...logger,
    calls: () => [
      ...logger.info.mock.calls,
      ...logger.warn.mock.calls,
      ...logger.error.mock.calls,
    ],
  };
}

describe("notice email outbox (NOT-001)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let org: string;
  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    org = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug, timezone) VALUES (${org}, 'Notices', ${org}, 'Europe/Madrid')`;
  }, 120000);
  const outboxRows = () =>
    withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) =>
        tx<{ attempts: number }[]>`SELECT attempts FROM notice_email_outbox`,
    );
  const clearOutbox = () =>
    withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) => tx`DELETE FROM notice_email_outbox`,
    );
  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("restores worker grants for a role provisioned after migration", async () => {
    await db.adminSql`REVOKE SELECT, UPDATE, DELETE ON notice_email_outbox FROM librehr_worker`;
    await db.adminSql`REVOKE EXECUTE ON FUNCTION librehr_due_notice_emails(integer) FROM librehr_worker`;
    await db.adminSql`SELECT librehr_grant_worker_privileges()`;
    const [row] = await db.adminSql<
      { table_ok: boolean; function_ok: boolean }[]
    >`
      SELECT has_table_privilege('librehr_worker', 'notice_email_outbox', 'SELECT,UPDATE,DELETE') AS table_ok,
        has_function_privilege('librehr_worker', 'librehr_due_notice_emails(integer)', 'EXECUTE') AS function_ok`;
    expect(row).toMatchObject({ table_ok: true, function_ok: true });
  });

  it("retains failed mail for retry, then deletes it after delivery", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('test@example.invalid', '{"template":"document","appUrl":"https://example.invalid","locale":"en"}'::jsonb)`;
    });
    const sendMail = vi
      .fn()
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(undefined);
    await dispatchNoticeEmails(db.workerSql, { sendMail });
    const failed = await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) =>
        tx<{ attempts: number }[]>`SELECT attempts FROM notice_email_outbox`,
    );
    expect(failed[0]?.attempts).toBe(1);
    await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) => tx`UPDATE notice_email_outbox SET next_attempt_at = now()`,
    );
    await dispatchNoticeEmails(db.workerSql, { sendMail });
    expect(sendMail).toHaveBeenCalledTimes(2);
    const remaining = await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) => tx`SELECT id FROM notice_email_outbox`,
    );
    expect(remaining).toHaveLength(0);
  });

  it("drops an invalid recipient at once and logs it without PII", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('malformed-recipient', ${tx.json(DOCUMENT)})`;
    });
    const sendMail = vi.fn();
    const logger = spyLogger();
    await dispatchNoticeEmails(db.workerSql, { sendMail }, 72, logger);
    expect(sendMail).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "invalid_recipient",
        requirement: "NOT-001",
        organizationId: org,
        noticeId: expect.any(String),
      }),
    );
    expect(JSON.stringify(logger.calls())).not.toContain("malformed-recipient");
    expect(await outboxRows()).toHaveLength(0);
  });

  it("drops a payload the worker cannot render and logs the reason", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('private@example.invalid', '{"template":"unknown","appUrl":"https://example.invalid","locale":"en","employeeName":"Private Person"}'::jsonb)`;
    });
    const sendMail = vi.fn();
    const logger = spyLogger();
    await dispatchNoticeEmails(db.workerSql, { sendMail }, 72, logger);
    expect(sendMail).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_payload" }),
    );
    const logged = JSON.stringify(logger.calls());
    expect(logged).not.toContain("private@example.invalid");
    expect(logged).not.toContain("Private Person");
    expect(await outboxRows()).toHaveLength(0);
  });

  it("logs every failed SMTP attempt with its error class and code, never the recipient", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('private@example.invalid', ${tx.json(DOCUMENT)})`;
    });
    const smtpError = Object.assign(
      new Error("550 5.1.1 <private@example.invalid>: user unknown"),
      { code: "EENVELOPE", responseCode: 550 },
    );
    const sendMail = vi.fn().mockRejectedValue(smtpError);
    const logger = spyLogger();
    await dispatchNoticeEmails(db.workerSql, { sendMail }, 72, logger);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: "notice email delivery failed",
        requirement: "NOT-001",
        organizationId: org,
        noticeId: expect.any(String),
        attempt: 1,
        errorName: "Error",
        errorCode: "EENVELOPE",
        responseCode: 550,
      }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ sent: 0, failed: 1, dropped: 0, expired: 0 }),
    );
    expect(JSON.stringify(logger.calls())).not.toContain("private@example");
    const rows = await outboxRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.attempts).toBe(1);
    await clearOutbox();
  });

  it("logs a missing SMTP configuration as a failed attempt", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('test@example.invalid', ${tx.json(DOCUMENT)})`;
    });
    const logger = spyLogger();
    await dispatchNoticeEmails(db.workerSql, null, 72, logger);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "smtp_not_configured", attempt: 1 }),
    );
    await clearOutbox();
  });

  it("commits the claim before sending: no transaction or row lock is held across SMTP", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('test@example.invalid', ${tx.json(DOCUMENT)})`;
    });
    const seen: Array<{ attempts: number; idleInTx: number }> = [];
    const nested = vi.fn();
    const sendMail = vi.fn(async () => {
      // Lockable from another session right now: nobody holds the row.
      const [row] = await db.adminSql.begin(
        (tx) => tx<{ attempts: number }[]>`
          SELECT attempts FROM notice_email_outbox FOR UPDATE NOWAIT`,
      );
      const [activity] = await db.adminSql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND usename = 'librehr_worker'
          AND state LIKE 'idle in transaction%'`;
      seen.push({ attempts: row?.attempts ?? -1, idleInTx: activity?.n ?? -1 });
      // A concurrent sweep skips the leased row instead of sending it twice.
      await dispatchNoticeEmails(db.workerSql, { sendMail: nested });
    });
    await dispatchNoticeEmails(db.workerSql, { sendMail });
    expect(sendMail).toHaveBeenCalledOnce();
    expect(nested).not.toHaveBeenCalled();
    expect(seen).toEqual([{ attempts: 1, idleInTx: 0 }]);
    expect(await outboxRows()).toHaveLength(0);
  });

  it("stops claiming once the sweep's time budget is spent", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('test@example.invalid', ${tx.json(DOCUMENT)})`;
    });
    const sendMail = vi.fn();
    let t = 0;
    // The first reading sets the deadline; the next is ten minutes later.
    const now = () => (t++ === 0 ? 0 : 10 * 60 * 1000);
    await dispatchNoticeEmails(
      db.workerSql,
      { sendMail },
      72,
      spyLogger(),
      now,
    );
    expect(sendMail).not.toHaveBeenCalled();
    expect((await outboxRows())[0]?.attempts).toBe(0);
    await clearOutbox();
  });

  it("rolls back queued mail with its originating transaction", async () => {
    await expect(
      withTenant(db.appSql, { organizationId: org }, async (tx) => {
        await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('test@example.invalid', '{"template":"document","appUrl":"https://example.invalid","locale":"en"}'::jsonb)`;
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const rows = await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) => tx`SELECT id FROM notice_email_outbox`,
    );
    expect(rows).toHaveLength(0);
  });
  it("deletes expired undelivered content and emits a warning without PII", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload, created_at)
        VALUES ('private@example.invalid', '{"template":"document","appUrl":"https://example.invalid","locale":"en"}'::jsonb, now() - interval '73 hours')`;
    });
    const logger = spyLogger();
    await dispatchNoticeEmails(db.workerSql, null, 72, logger);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ attempts: 0, organizationId: org }),
    );
    expect(JSON.stringify(logger.calls())).not.toContain(
      "private@example.invalid",
    );
    const rows = await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) => tx`SELECT id FROM notice_email_outbox`,
    );
    expect(rows).toHaveLength(0);
  });
});
