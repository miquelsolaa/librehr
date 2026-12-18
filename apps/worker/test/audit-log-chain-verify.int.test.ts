import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTestDatabase, type TestDatabase } from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { withTenant, type Sql } from "@librehr/db";
import { handleAuditVerifyChain } from "../src/queues/audit.verify-chain.js";

const KEY = "worker_test_time_chain_key_32_chars_min";

// ADM-002 (audit findings 47, 68, 71, 81, 91): the daily audit.verify-chain
// job also verifies the organization's audit_log hash chain, in batches,
// records the result and logs problems as errors.
describe("audit.verify-chain: audit_log chain (ADM-002)", () => {
  let db: TestDatabase;
  let app: Sql;
  let worker: Sql;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for chain verification");
    db = database;
    await runMigrations(db.connectionString);
    app = await db.appSql();
    worker = await db.workerSql();
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  async function orgWithEntries(count: number) {
    const orgId = randomUUID();
    await db.sql`INSERT INTO organizations (id, name, slug) VALUES (${orgId}, 'Chain', ${`chain-${orgId.slice(0, 8)}`})`;
    for (let i = 0; i < count; i++) {
      await withTenant(
        app,
        { organizationId: orgId },
        (tx) => tx`INSERT INTO audit_log (action, resource_type, metadata)
          VALUES ('fixture.entry', 'fixture', ${tx.json({ note: "Private note" })})`,
      );
    }
    return orgId;
  }

  const run = (organizationId: string) => {
    const logger = { info: vi.fn(), error: vi.fn() };
    return {
      logger,
      result: handleAuditVerifyChain(
        {
          id: "job-1",
          data: { organizationId, runDate: "2026-12-18", batchSize: 2 },
        },
        { sql: worker, timeChainKey: KEY, logger },
      ),
    };
  };

  const lastRecord = (orgId: string) =>
    withTenant(
      db.sql,
      { organizationId: orgId },
      async (tx) =>
        (
          await tx<{ metadata: Record<string, unknown> }[]>`
          SELECT metadata FROM audit_log
          WHERE organization_id = ${orgId} AND action = 'audit.chain_verified'
          ORDER BY chain_seq DESC LIMIT 1`
        )[0]?.metadata,
    );

  it("verifies the chain across batches and records the head", async () => {
    const orgId = await orgWithEntries(5);
    const { result, logger } = run(orgId);
    const report = await result;
    // 5 fixtures and this run's time.chain_verified entry.
    expect(report.auditLog).toMatchObject({
      status: "verified",
      linksChecked: 6,
      problemCount: 0,
      issues: [],
    });
    expect(logger.error).not.toHaveBeenCalled();
    const record = await lastRecord(orgId);
    expect(record).toMatchObject({
      runDate: "2026-12-18",
      status: "verified",
      linksChecked: 6,
      problemCount: 0,
      head: { seq: 6, hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });

    // The next run checks its own earlier entry as well.
    expect((await run(orgId).result).auditLog).toMatchObject({
      status: "verified",
      linksChecked: 8,
    });
  });

  it("reports an altered entry as tampered and logs an error without contents", async () => {
    const orgId = await orgWithEntries(3);
    await withTenant(db.sql, { organizationId: orgId }, async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE audit_log SET metadata = '{"note":"edited"}'
        WHERE organization_id = ${orgId} AND chain_seq = 2`;
    });
    const { result, logger } = run(orgId);
    const report = await result;
    expect(report.auditLog).toMatchObject({
      status: "tampered",
      problemCount: 1,
      problems: { row_mismatch: 1 },
      issues: [{ seq: 2, kind: "row_mismatch" }],
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: "ADM-002",
        status: "tampered",
        problemCount: 1,
      }),
    );
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).not.toContain("Private note");
    expect(logged).not.toContain("edited");
    expect(await lastRecord(orgId)).toMatchObject({
      status: "tampered",
      problems: { row_mismatch: 1 },
    });
  });

  it("logs the verified head, so external log storage can anchor it", async () => {
    const orgId = await orgWithEntries(2);
    const { result, logger } = run(orgId);
    const report = await result;
    expect(report.auditLog.head).toEqual({
      seq: 3,
      hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: "audit log chain verification finished",
        status: "verified",
        head: report.auditLog.head,
      }),
    );
  });

  it("detects history rewritten consistently since the previous run", async () => {
    const orgId = await orgWithEntries(3);
    expect((await run(orgId).result).auditLog.status).toBe("verified");
    // Rewrite entry 2 and re-hash every later row and link, as the database
    // owner could: each link verifies, but the recorded head no longer does.
    await withTenant(db.sql, { organizationId: orgId }, async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`UPDATE audit_log SET metadata = '{"note":"edited"}'
        WHERE organization_id = ${orgId} AND chain_seq = 2`;
      await tx.unsafe(`DO $$
        DECLARE r record; prior text;
        BEGIN
          SELECT hash INTO prior FROM audit_log
            WHERE organization_id = '${orgId}' AND chain_seq = 1;
          FOR r IN SELECT id, chain_seq FROM audit_log
            WHERE organization_id = '${orgId}' AND chain_seq >= 2 ORDER BY chain_seq LOOP
            UPDATE audit_log SET prev_hash = prior WHERE id = r.id;
            UPDATE audit_log a SET hash = librehr_audit_hash(a) WHERE a.id = r.id
              RETURNING hash INTO prior;
            UPDATE audit_chain_links SET hash = prior,
              prev_hash = (SELECT prev_hash FROM audit_log WHERE id = r.id)
              WHERE organization_id = '${orgId}' AND seq = r.chain_seq;
          END LOOP;
        END $$`);
    });
    const { result, logger } = run(orgId);
    expect((await result).auditLog).toMatchObject({
      status: "tampered",
      problems: { tail_rewound: 1 },
    });
    expect(logger.error).toHaveBeenCalled();
  });
});
