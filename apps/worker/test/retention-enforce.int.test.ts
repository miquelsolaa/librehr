import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { TimeRepository, withTenant, type Sql } from "@librehr/db";
import { computeEventHashV2 } from "@librehr/core";
import { handleRetentionEnforce } from "../src/queues/retention.enforce.js";
import { handleRetentionSweepGlobal } from "../src/queues/retention.sweep-global.js";

const CHAIN_KEY = "worker_test_time_chain_key_32_chars_min";

// ADM-005 (issues #32, #193): the retention run against a production-like
// database (the worker's librehr_worker role, RLS forced). Without both the
// instance and the organization switch, nothing may be deleted.
describe("retention.enforce (ADM-005)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let worker: Sql;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const userId = randomUUID();
  const RUN_DATE = "2026-11-26";
  const TITLE = "Confidential payroll title";
  const time = new TimeRepository();

  async function seed(org: string): Promise<void> {
    await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, ${org}, ${org}, 'Europe/Madrid')`;
    await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
      const doc = (
        category: string,
        createdAt: string,
        deletedAt: string | null,
      ) =>
        tx`INSERT INTO documents (title, category, created_by_id, created_at, deleted_at)
          VALUES (${TITLE}, ${category}, ${userId}, ${createdAt}, ${deletedAt})`;
      // Past the 30-day grace (cutoff 2026-10-28 in Madrid).
      await doc("other", "2026-01-01T00:00:00Z", "2026-10-01T00:00:00Z");
      // Statutory and older than 4 years: eligible.
      await doc("contracts", "2020-01-01T00:00:00Z", "2026-10-01T00:00:00Z");
      // Statutory but younger than 4 years: held back.
      await doc("payslips", "2025-01-01T00:00:00Z", "2026-10-01T00:00:00Z");
      // Still in grace, and live.
      await doc("other", "2026-01-01T00:00:00Z", "2026-11-20T00:00:00Z");
      await doc("other", "2026-01-01T00:00:00Z", null);
      await tx`INSERT INTO audit_log (action, resource_type, created_at)
        VALUES ('test.old', 'organization', '2020-06-01T00:00:00Z')`;
      // One clock event past the 4-year period (cutoff 2022-11-27 in Madrid)
      // and one inside it, through the repository so the chain stays valid.
      const employeeId = randomUUID();
      await tx`INSERT INTO employees (id, first_name, last_name, email)
        VALUES (${employeeId}, 'Clock', 'Worker', ${`${employeeId}@example.invalid`})`;
      for (const occurredAt of [
        "2022-11-26T12:00:00Z",
        "2026-11-02T08:00:00Z",
      ]) {
        await time.appendEvent(
          tx,
          (link) => computeEventHashV2(CHAIN_KEY, link),
          {
            organizationId: org,
            employeeId,
            eventType: "clock_in",
            occurredAt: new Date(occurredAt),
            source: "web",
            actorId: employeeId,
          },
        );
      }
    });
  }

  const run = (
    organizationId: string,
    dryRun?: boolean,
    enforcementEnabled = false,
  ) => {
    const logger = { info: vi.fn() };
    const data =
      dryRun === undefined
        ? { organizationId, runDate: RUN_DATE }
        : { organizationId, runDate: RUN_DATE, dryRun };
    return {
      logger,
      result: handleRetentionEnforce(
        { id: "job-r", data },
        { sql: worker, logger, enforcementEnabled },
      ),
    };
  };

  const countAll = async () => {
    const rows = await db.adminSql<
      { docs: number; audit: number; time: number }[]
    >`
      SELECT (SELECT count(*) FROM documents)::int AS docs,
             (SELECT count(*) FROM audit_log WHERE action = 'test.old')::int AS audit,
             (SELECT count(*) FROM time_events)::int AS time`;
    return rows[0];
  };

  const runEntries = (org: string) =>
    db.adminSql<{ resourceId: string; metadata: Record<string, unknown> }[]>`
      SELECT resource_id AS "resourceId", metadata FROM audit_log
      WHERE organization_id = ${org} AND action = 'retention.run'
      ORDER BY created_at, id`;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for retention tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    worker = db.workerSql;
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${userId}, 'retention-worker@example.invalid', 'Retention')`;
    await seed(orgA);
    await seed(orgB);
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("reports eligible counts per category, deletes nothing and audits the run with counts only", async () => {
    const before = await countAll();
    const { result, logger } = run(orgA);
    const report = await result;

    expect(report).toMatchObject({
      organizationId: orgA,
      runDate: RUN_DATE,
      dryRun: false,
      instanceEnforcement: false,
      enforced: false,
    });
    expect(report.categories.deleted_documents).toEqual({
      action: "report_only",
      retentionDays: 30,
      source: "default",
      cutoffDate: "2026-10-28",
      eligible: 2,
      enforced: false,
      affected: 0,
    });
    // A hold, never a deletion basis: the held payslip is not eligible; the
    // contract past both periods is already counted under deleted_documents.
    expect(report.categories.statutory_documents).toMatchObject({
      eligible: 0,
      heldBack: 1,
    });
    expect(report.categories.deleted_documents).not.toHaveProperty("heldBack");
    expect(report.categories.audit_log.eligible).toBe(1);
    expect(report.categories.time_records).toMatchObject({
      retentionDays: 1461,
      cutoffDate: "2022-11-27",
      eligible: 1,
    });
    expect(report.categories.audit_log.action).toBe("delete");
    for (const category of Object.values(report.categories)) {
      expect(category.enforced).toBe(false);
    }

    expect(await countAll()).toEqual(before);

    const entries = await runEntries(orgA);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      resourceId: orgA,
      metadata: {
        runDate: RUN_DATE,
        dryRun: false,
        enforced: false,
        categories: {
          deleted_documents: { eligible: 2 },
          statutory_documents: { eligible: 0, heldBack: 1 },
          time_records: { eligible: 1 },
        },
      },
    });
    const written = JSON.stringify([entries, logger.info.mock.calls]);
    expect(written).not.toContain(TITLE);
    expect(written).not.toContain("example.invalid");
  });

  it("never counts or audits another organization's rows", async () => {
    // orgB holds identical data; orgA's counts stay its own.
    const report = await run(orgA).result;
    expect(report.categories.deleted_documents.eligible).toBe(2);
    expect(report.categories.audit_log.eligible).toBe(1);
    expect(await runEntries(orgB)).toHaveLength(0);
  });

  it("only reports while the instance switch is off, even with dryRun: false, and is safe to re-run", async () => {
    await withTenant(
      db.adminSql,
      { organizationId: orgB },
      (
        tx,
      ) => tx`INSERT INTO retention_policies (category, retention_days, enforcement_enabled)
        VALUES ('audit_log', 1095, true)`,
    );
    const before = await countAll();
    const first = await run(orgB, false).result;
    const second = await run(orgB, false).result;
    expect(first.enforced).toBe(false);
    expect(first.categories.audit_log).toMatchObject({
      eligible: 1,
      enforced: false,
      affected: 0,
    });
    expect(second).toEqual(first);
    expect(await countAll()).toEqual(before);
    expect(await runEntries(orgB)).toHaveLength(2);
  });

  it("applies the organization's configured period and its time zone", async () => {
    const org = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, ${org}, ${org}, 'Atlantic/Canary')`;
    await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO retention_policies (category, retention_days)
        VALUES ('deleted_documents', 60)`;
      await tx`INSERT INTO documents (title, category, created_by_id, deleted_at)
        VALUES ('Doc', 'other', ${userId}, '2026-09-27T22:30:00Z'),
               ('Doc', 'other', ${userId}, '2026-09-27T23:30:00Z')`;
    });
    const report = await run(org).result;
    // Cutoff 2026-09-28 starts at 2026-09-27T23:00Z in the Canaries, so only
    // the first delete (22:30Z, still 27 September there) is eligible.
    expect(report.categories.deleted_documents).toMatchObject({
      retentionDays: 60,
      source: "configured",
      cutoffDate: "2026-09-28",
      eligible: 1,
    });
  });

  it("enforces nothing in a dry run or for categories the organization did not enable", async () => {
    // orgA enabled nothing; orgB (above) enabled audit_log.
    const before = await countAll();
    const notEnabled = await run(orgA, undefined, true).result;
    expect(notEnabled).toMatchObject({
      instanceEnforcement: true,
      enforced: false,
    });
    const dry = await run(orgB, true, true).result;
    expect(dry).toMatchObject({ dryRun: true, enforced: false });
    expect(await countAll()).toEqual(before);
  });

  it("purges the enabled organization's old audit entries when both switches are on, and audits the run", async () => {
    const auditOld = (org: string) =>
      db.adminSql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log
        WHERE organization_id = ${org} AND action = 'test.old'`;
    const before = await countAll();
    const { result, logger } = run(orgB, undefined, true);
    const report = await result;
    expect(report).toMatchObject({ dryRun: false, enforced: true });
    expect(report.categories.audit_log).toMatchObject({
      action: "delete",
      eligible: 1,
      enforced: true,
      affected: 1,
    });
    // Other categories have no enforcer or are not enabled.
    expect(report.categories.time_records.enforced).toBe(false);
    expect(report.categories.deleted_documents.enforced).toBe(false);
    expect((await auditOld(orgB))[0]?.n).toBe(0);
    expect((await auditOld(orgA))[0]?.n).toBe(1);
    expect(await countAll()).toEqual({
      ...before,
      audit: (before?.audit ?? 0) - 1,
    });

    const entries = await runEntries(orgB);
    expect(entries.at(-1)?.metadata).toMatchObject({
      dryRun: false,
      instanceEnforcement: true,
      enforced: true,
      categories: { audit_log: { enforced: true, affected: 1 } },
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(
      "example.invalid",
    );

    // Idempotent: nothing more is eligible, and earlier run entries are newer
    // than the cutoff.
    const again = await run(orgB, undefined, true).result;
    expect(again.categories.audit_log).toMatchObject({
      eligible: 0,
      affected: 0,
    });
  });

  it("rejects an unknown organization id format without writing anything", async () => {
    await expect(run("not-a-uuid").result).rejects.toThrow(
      /invalid retention.enforce payload/,
    );
  });
});

describe("retention.sweep-global (ADM-005)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let worker: Sql;
  const userId = randomUUID();

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for retention tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    worker = db.workerSql;
    await db.adminSql`INSERT INTO users (id, email, name)
      VALUES (${userId}, 'sweep@example.invalid', 'Sweep')`;
  }, 120000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("deletes password reset links older than 30 days and keeps newer ones", async () => {
    await db.adminSql`INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, created_at)
      VALUES (${userId}, ${randomUUID()}, now() - interval '31 days', now() - interval '31 days'),
             (${userId}, ${randomUUID()}, now() - interval '1 day', now() - interval '29 days')`;
    await db.adminSql`INSERT INTO login_email_change_tokens
      (user_id, new_email, credential_fingerprint, token_hash, expires_at)
      VALUES (${userId}, 'expired@example.invalid', 'test', ${randomUUID()}, now() - interval '1 minute'),
             (${userId}, 'fresh@example.invalid', 'test', ${randomUUID()}, now() + interval '1 hour')`;
    await db.adminSql`INSERT INTO email_verification_tokens
      (user_id, email, token_hash, expires_at, created_at)
      VALUES (${userId}, 'old@example.invalid', ${randomUUID()}, now() + interval '1 day', now() - interval '31 days'),
             (${userId}, 'new@example.invalid', ${randomUUID()}, now() + interval '1 day', now())`;
    await expect(
      worker`SELECT new_email FROM login_email_change_tokens`,
    ).rejects.toMatchObject({ code: "42501" });
    const logger = { info: vi.fn() };
    const report = await handleRetentionSweepGlobal(
      { id: "job-s", data: { runDate: "2026-11-26" } },
      { sql: worker, logger },
    );
    expect(report).toEqual({
      runDate: "2026-11-26",
      passwordResetTokensDeleted: 1,
      emailVerificationTokensDeleted: 1,
      loginEmailChangeTokensDeleted: 1,
    });
    const verifyLeft = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM email_verification_tokens`;
    expect(verifyLeft[0]?.n).toBe(1);
    const left = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM password_reset_tokens`;
    expect(left[0]?.n).toBe(1);
    const changeRows =
      await db.adminSql`SELECT new_email FROM login_email_change_tokens`;
    expect(changeRows).toEqual([{ new_email: "fresh@example.invalid" }]);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(
      "example.invalid",
    );
  });
});
