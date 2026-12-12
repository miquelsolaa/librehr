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

  it("does not send an invalid recipient and retains the message for retry", async () => {
    await withTenant(db.appSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO notice_email_outbox (recipient, payload) VALUES ('malformed-recipient', '{"template":"document","appUrl":"https://example.invalid","locale":"en"}'::jsonb)`;
    });
    const sendMail = vi.fn();
    const warn = vi.fn();
    await dispatchNoticeEmails(db.workerSql, { sendMail }, 72, { warn });
    expect(sendMail).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      "malformed-recipient",
    );
    const rows = await withTenant(
      db.workerSql,
      { organizationId: org },
      (tx) =>
        tx<
          { attempts: number }[]
        >`DELETE FROM notice_email_outbox RETURNING attempts`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.attempts).toBe(1);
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
    const warn = vi.fn();
    await dispatchNoticeEmails(db.workerSql, null, 72, { warn });
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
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
