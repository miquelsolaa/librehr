import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { AuditRepository, withTenant } from "@librehr/db";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-008 full access logging (audit findings 15 and 34): every read an
// auditor (labour inspector) makes of other people's time bank, corrections,
// roster, swaps or the audit log (list, export, integrity check) writes one
// inspector.* entry with ids, filters and counts only. Other roles' reads are
// not logged.
const READS = [
  {
    action: "inspector.time_bank_access",
    path: (f: ScopedOrgFixture) =>
      `/v1/time/time-bank?employeeId=${f.peer.employeeId}`,
  },
  {
    action: "inspector.time_corrections_access",
    path: () => "/v1/time/corrections?status=pending",
  },
  {
    action: "inspector.shift_roster_access",
    path: () =>
      "/v1/shifts/assignments?startDate=2026-11-02&endDate=2026-11-08",
  },
  {
    action: "inspector.shift_swaps_access",
    path: () => "/v1/shifts/swaps",
  },
  {
    action: "inspector.audit_log_access",
    path: () => "/v1/audit?resourceType=employee&limit=10",
  },
  {
    action: "inspector.audit_chain_status_access",
    path: () => "/v1/audit/chain-status",
  },
  {
    action: "inspector.audit_log_export",
    path: () => "/v1/audit/export?resourceType=employee",
  },
] as const;

describe("inspector read logging (TIM-008)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;

  const get = (path: string, person: FixturePerson) =>
    app.request(path, { headers: as(person) });

  const entries = (orgId: string, action: string) =>
    withTenant(
      db.sql,
      { organizationId: orgId },
      (tx) => tx<
        {
          actorId: string;
          resourceId: string | null;
          metadata: Record<string, unknown> | null;
        }[]
      >`
        SELECT actor_id::text AS "actorId", resource_id AS "resourceId", metadata
        FROM audit_log
        WHERE organization_id = ${orgId} AND action = ${action}
        ORDER BY chain_seq`,
    );

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "insp-a");
    b = await seedScopedOrg(db.sql, "insp-b");
    // Records of two employees in each list an auditor reads unfiltered.
    for (const person of [a.report, a.peer]) {
      await db.sql`
        INSERT INTO time_corrections
          (organization_id, employee_id, proposed_event_type, proposed_occurred_at, reason)
        VALUES (${a.orgId}, ${person.employeeId}, 'clock_in', '2026-11-03T08:00:00Z', 'Fixture')`;
      await db.sql`
        INSERT INTO shift_assignments (organization_id, employee_id, date)
        VALUES (${a.orgId}, ${person.employeeId}, '2026-11-03')`;
    }
    await db.sql`
      INSERT INTO shift_swaps (organization_id, requester_id, target_employee_id, requester_date, target_date)
      VALUES (${a.orgId}, ${a.report.employeeId}, ${a.peer.employeeId}, '2026-11-04', '2026-11-05')`;
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.auditor, b.auditor]),
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  it("requires authentication", async () => {
    for (const read of READS) {
      expect((await app.request(read.path(a))).status).toBe(401);
    }
  });

  it("logs one entry per auditor read, without names or emails", async () => {
    for (const read of READS) {
      const res = await get(read.path(a), a.auditor);
      expect(res.status, read.action).toBe(200);
      await res.text();
      const rows = await entries(a.orgId, read.action);
      expect(rows, read.action).toHaveLength(1);
      expect(rows[0]?.actorId).toBe(a.auditor.id);
      const text = JSON.stringify(rows[0]);
      expect(text).not.toContain("@");
      expect(text).not.toContain(a.peer.name);
    }
    expect(
      (await entries(a.orgId, "inspector.time_bank_access"))[0]?.resourceId,
    ).toBe(a.peer.employeeId);
    expect(
      (await entries(a.orgId, "inspector.shift_roster_access"))[0]?.metadata,
    ).toMatchObject({ periodStart: "2026-11-02", periodEnd: "2026-11-08" });
    expect(
      (await entries(a.orgId, "inspector.audit_log_access"))[0]?.metadata,
    ).toMatchObject({ resourceType: "employee", paged: false });
  });

  it("names the employees an unfiltered read returned, ids only", async () => {
    const expected = [a.report.employeeId, a.peer.employeeId].sort();
    for (const action of [
      "inspector.time_corrections_access",
      "inspector.shift_roster_access",
      "inspector.shift_swaps_access",
    ]) {
      const [entry] = await entries(a.orgId, action);
      expect(entry?.metadata, action).toMatchObject({
        employeeIds: expected,
        employeeIdsTruncated: false,
      });
    }
    // GDPR art. 15: the subject's export attributes those reads to them.
    const about = await withTenant(db.sql, { organizationId: a.orgId }, (tx) =>
      new AuditRepository().listAboutSubject(tx, {
        employeeId: a.peer.employeeId,
        userId: a.peer.id,
      }),
    );
    const actions = about.map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        "inspector.time_corrections_access",
        "inspector.shift_roster_access",
        "inspector.shift_swaps_access",
      ]),
    );
  });

  it("logs an auditor's audit-log export instead of a plain audit.export", async () => {
    const plain = await entries(a.orgId, "audit.export");
    expect(plain.filter((r) => r.actorId === a.auditor.id)).toEqual([]);
    expect(
      (await entries(a.orgId, "inspector.audit_log_export"))[0]?.metadata,
    ).toMatchObject({ resourceType: "employee", rowCount: expect.any(Number) });
    expect(
      (await entries(a.orgId, "inspector.audit_chain_status_access"))[0]
        ?.metadata,
    ).toEqual({ found: false });
  });

  it("does not log an administrator's reads", async () => {
    for (const read of READS) {
      const before = (await entries(a.orgId, read.action)).length;
      const res = await get(read.path(a), a.admin);
      expect(res.status, read.action).toBe(200);
      await res.text();
      expect(await entries(a.orgId, read.action)).toHaveLength(before);
    }
  });

  it("logs nothing for a rejected request", async () => {
    const before = (await entries(a.orgId, "inspector.shift_roster_access"))
      .length;
    const res = await get(
      "/v1/shifts/assignments?startDate=2026-11-08&endDate=2026-11-02",
      a.auditor,
    );
    expect(res.status).toBe(400);
    expect(
      await entries(a.orgId, "inspector.shift_roster_access"),
    ).toHaveLength(before);
  });

  it("never reaches or logs against another organization", async () => {
    const res = await get(
      `/v1/time/time-bank?employeeId=${a.peer.employeeId}`,
      b.auditor,
    );
    expect(res.status).toBe(404);
    expect(
      (await entries(a.orgId, "inspector.time_bank_access")).filter(
        (r) => r.actorId === b.auditor.id,
      ),
    ).toEqual([]);
    expect(await entries(b.orgId, "inspector.time_bank_access")).toEqual([]);
  });
});
