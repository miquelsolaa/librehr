import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-008 full access logging (audit findings 15 and 34): every read an
// auditor (labour inspector) makes of other people's time bank, corrections,
// roster, swaps or the audit log writes one inspector.* entry with ids,
// filters and counts only. Other roles' reads are not logged.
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

  it("does not log an administrator's reads", async () => {
    for (const read of READS) {
      const before = (await entries(a.orgId, read.action)).length;
      expect((await get(read.path(a), a.admin)).status, read.action).toBe(200);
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
