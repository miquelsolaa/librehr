import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant, type TenantTx } from "../src/with-tenant.js";
import { RetentionRepository } from "../src/repositories/retention.repository.js";

const KEEP = ["retention.run", "time.chain_verified"];
const OLD_CUTOFF = new Date("2023-01-01T00:00:00Z");

// ADM-005 (issue #193, migration 0053): the audit_log purge function. Only
// librehr_worker may call it, only for an organization that enabled
// audit_log enforcement, only past the configured period, and it never
// opens audit_log to a plain DELETE.
describe("audit_log retention purge (0053)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  const repo = new RetentionRepository();
  const orgA = randomUUID();
  const orgB = randomUUID();

  const asWorker = <T>(org: string, fn: (tx: TenantTx) => Promise<T>) =>
    withTenant(db.workerSql, { organizationId: org }, fn);

  async function seed(org: string): Promise<void> {
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, ${org}, ${org})`;
    await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO audit_log (action, resource_type, created_at) VALUES
        ('employee.updated', 'employee', '2020-01-01T00:00:00Z'),
        ('employee.updated', 'employee', '2021-01-01T00:00:00Z'),
        ('retention.run', 'organization', '2020-01-01T00:00:00Z'),
        ('retention.run', 'organization', '2021-01-01T00:00:00Z'),
        ('time.chain_verified', 'time_event_chain', '2020-06-01T00:00:00Z'),
        ('employee.updated', 'employee', '2026-01-01T00:00:00Z')`;
    });
  }

  const actions = async (org: string) =>
    (
      await db.adminSql<{ action: string; year: number }[]>`
        SELECT action, extract(year FROM created_at)::int AS year
        FROM audit_log WHERE organization_id = ${org}
        ORDER BY created_at, action`
    ).map((r) => `${r.action}@${r.year}`);

  const enable = (org: string, days: number, enabled = true) =>
    withTenant(
      db.appSql,
      { organizationId: org },
      (
        tx,
      ) => tx`INSERT INTO retention_policies (category, retention_days, enforcement_enabled)
        VALUES ('audit_log', ${days}, ${enabled})
        ON CONFLICT (organization_id, category)
        DO UPDATE SET retention_days = EXCLUDED.retention_days,
                      enforcement_enabled = EXCLUDED.enforcement_enabled`,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for retention tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
    await seed(orgA);
    await seed(orgB);
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("refuses to purge while the organization has not enabled enforcement", async () => {
    await expect(
      asWorker(orgA, (tx) => repo.purgeAuditLog(tx, OLD_CUTOFF, KEEP)),
    ).rejects.toThrow(/not enabled/);
    await enable(orgA, 1095, false);
    await expect(
      asWorker(orgA, (tx) => repo.purgeAuditLog(tx, OLD_CUTOFF, KEEP)),
    ).rejects.toThrow(/not enabled/);
  });

  it("refuses a cutoff inside the configured period", async () => {
    await enable(orgA, 1095);
    await expect(
      asWorker(orgA, (tx) => repo.purgeAuditLog(tx, new Date(), KEEP)),
    ).rejects.toThrow(/inside the configured audit_log retention period/);
  });

  it("deletes the tenant's old entries, keeps the newest of each kept action, and is idempotent", async () => {
    await enable(orgA, 1095);
    const deleted = await asWorker(orgA, (tx) =>
      repo.purgeAuditLog(tx, OLD_CUTOFF, KEEP),
    );
    expect(deleted).toBe(3);
    expect(await actions(orgA)).toEqual([
      "time.chain_verified@2020",
      "retention.run@2021",
      "employee.updated@2026",
    ]);
    expect(
      await asWorker(
        orgA,
        (tx) => tx`SELECT * FROM librehr_verify_audit_chain()`,
      ),
    ).toEqual([]);
    // orgB holds the same rows and did not enable anything.
    expect(await actions(orgB)).toHaveLength(6);

    expect(
      await asWorker(orgA, (tx) => repo.purgeAuditLog(tx, OLD_CUTOFF, KEEP)),
    ).toBe(0);
  });

  it("keeps time and inspector entries for four years whatever the period (0080)", async () => {
    const org = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, ${org}, ${org})`;
    // Ages relative to now, so the four-year floor is tested, not a date.
    await withTenant(db.adminSql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO audit_log (action, resource_type, created_at) VALUES
        ('time.export', 'time_export', now() - interval '2 years'),
        ('inspector.timesheet_access', 'timesheet', now() - interval '3 years'),
        ('time.correction.reject', 'time_correction', now() - interval '1000 days'),
        ('inspector.audit_log_export', 'audit_log', now() - interval '30 months'),
        ('employee.update', 'employee', now() - interval '2 years'),
        ('time.export', 'time_export', now() - interval '5 years'),
        ('inspector.timesheet_access', 'timesheet', now() - interval '5 years')`;
    });
    await enable(org, 365);
    const cutoff = new Date(Date.now() - 400 * 86_400_000);
    // The report counts what the purge will delete, floor included.
    const far = new Date("1900-01-01T00:00:00Z");
    const counts = await asWorker(org, (tx) =>
      repo.countEligible(tx, {
        timeRecords: far,
        leaveRecords: "1900-01-01",
        auditLog: cutoff,
        deletedDocuments: far,
        statutoryDocuments: far,
        statutoryDocumentCategories: [],
        notifications: far,
        invitations: far,
      }),
    );
    expect(counts.auditLog).toBe(3);
    const deleted = await asWorker(org, (tx) =>
      repo.purgeAuditLog(tx, cutoff, KEEP),
    );
    expect(deleted).toBe(3);
    const left = await db.adminSql<{ action: string }[]>`
      SELECT action FROM audit_log WHERE organization_id = ${org}
      ORDER BY created_at`;
    expect(left.map((r) => r.action)).toEqual([
      "inspector.timesheet_access",
      "time.correction.reject",
      "inspector.audit_log_export",
      "time.export",
    ]);
    // Purged entries leave their links: the chain still verifies.
    expect(
      await asWorker(
        org,
        (tx) => tx`SELECT * FROM librehr_verify_audit_chain()`,
      ),
    ).toEqual([]);
  });

  it("is not callable by the API role", async () => {
    await expect(
      withTenant(db.appSql, { organizationId: orgA }, (tx) =>
        repo.purgeAuditLog(tx, OLD_CUTOFF, KEEP),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("keeps audit_log closed to plain UPDATE and DELETE, even with the purge setting", async () => {
    await expect(
      asWorker(orgB, async (tx) => {
        await tx`SELECT set_config('librehr.retention_purge', 'audit_log', true)`;
        await tx`DELETE FROM audit_log`;
      }),
    ).rejects.toThrow(/permission denied/);
    // The owner holds DELETE, but the trigger refuses it without the setting.
    await expect(
      withTenant(owner, { organizationId: orgB }, (tx) =>
        tx.unsafe("DELETE FROM audit_log"),
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      withTenant(owner, { organizationId: orgB }, async (tx) => {
        await tx`SELECT set_config('librehr.retention_purge', 'audit_log', true)`;
        await tx.unsafe("UPDATE audit_log SET action = action");
      }),
    ).rejects.toThrow(/append-only/);
    expect(await actions(orgB)).toHaveLength(6);
  });
});
