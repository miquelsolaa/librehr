import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { AuditRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// ADM-002 (audit findings 47, 68, 71, 81, 91): admins and auditors see the
// newest audit-log chain verification of their own organization.
describe("GET /v1/audit/chain-status", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let fresh: ScopedOrgFixture;

  const record = (orgId: string, metadata: Record<string, unknown>) =>
    withTenant(db.sql, { organizationId: orgId }, (tx) =>
      new AuditRepository().log(tx, {
        action: "audit.chain_verified",
        resourceType: "audit_chain",
        metadata,
      }),
    );
  const status = async (who: ScopedOrgFixture["admin"]) => {
    const res = await app.request("/v1/audit/chain-status", {
      headers: as(who),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "chain-status-a");
    b = await seedScopedOrg(db.sql, "chain-status-b");
    fresh = await seedScopedOrg(db.sql, "chain-status-c");
    await record(a.orgId, {
      runDate: "2026-12-17",
      status: "tampered",
      linksChecked: 10,
      problemCount: 1,
      problems: { row_mismatch: 1 },
    });
    await record(a.orgId, {
      runDate: "2026-12-18",
      status: "verified",
      linksChecked: 12,
      problemCount: 0,
      problems: {},
      head: { seq: 12, hash: "f".repeat(64) },
    });
    await record(b.orgId, {
      runDate: "2026-12-18",
      status: "tampered",
      linksChecked: 3,
      problemCount: 2,
      problems: { missing_row: 2 },
    });
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.auditor,
        a.manager,
        a.report,
        fresh.admin,
      ]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    expect((await app.request("/v1/audit/chain-status")).status).toBe(401);
  });

  it("returns the organization's newest run to admins and auditors", async () => {
    for (const who of [a.admin, a.auditor]) {
      const res = await status(who);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        lastRun: {
          runDate: "2026-12-18",
          verifiedAt: expect.stringMatching(/Z$/),
          status: "verified",
          linksChecked: 12,
          problemCount: 0,
          problems: {},
        },
      });
    }
  });

  it("forbids managers and employees", async () => {
    for (const who of [a.manager, a.report]) {
      expect((await status(who)).status).toBe(403);
    }
  });

  it("never shows another organization's run", async () => {
    expect(await status(fresh.admin)).toEqual({
      status: 200,
      body: { lastRun: null },
    });
  });

  it("takes the newest run by chain position, not by clock", async () => {
    // A later run stamped earlier (clock step back on the worker host) is
    // still the newest: the chain order is the commit order.
    const late = await seedScopedOrg(db.sql, "chain-status-d");
    const run = (runDate: string, createdAt: string) =>
      withTenant(
        db.sql,
        { organizationId: late.orgId },
        (tx) => tx`
          INSERT INTO audit_log (organization_id, action, resource_type, metadata, created_at)
          VALUES (${late.orgId}, 'audit.chain_verified', 'audit_chain',
            ${tx.json({ runDate, status: "verified", linksChecked: 1, problemCount: 0, problems: {} })},
            ${createdAt})`,
      );
    await run("2026-12-17", "2026-12-17T03:00:00Z");
    await run("2026-12-18", "2026-12-16T03:00:00Z");
    const latest = await withTenant(
      db.sql,
      { organizationId: late.orgId },
      (tx) => new AuditRepository().latestByAction(tx, "audit.chain_verified"),
    );
    expect(latest?.metadata).toMatchObject({ runDate: "2026-12-18" });
  });

  it("does not present an unreadable record as verified", async () => {
    await record(fresh.orgId, { runDate: "not a date", status: "verified" });
    expect((await status(fresh.admin)).body).toEqual({ lastRun: null });
  });
});
