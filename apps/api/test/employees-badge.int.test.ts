import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { hashKioskPin } from "@librehr/core";
import { createApp } from "../src/app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-010: kiosk badges are assigned by HR/admin only, are unique per
// organization, and the kiosk lookup resolves to exactly one employee.
describe("kiosk badges (TIM-010)", () => {
  let db: TestDatabase;
  let appSql: Sql;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    appSql = await db.appSql();
    a = await seedScopedOrg(db.sql, "badge-a");
    b = await seedScopedOrg(db.sql, "badge-b");
    app = createApp({
      sql: appSql,
      rateLimitStore: isolatedRateLimitStore(appSql),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        b.admin,
      ]),
      timeChainKey: "api_test_time_chain_key_at_least_32_chars",
      trustProxy: 1,
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  beforeEach(async () => {
    await db.sql`
      UPDATE employees SET badge_id = NULL, pin_hash = NULL, pin_salt = NULL
      WHERE organization_id IN (${a.orgId}, ${b.orgId})
    `;
  });

  const putBadge = (id: string, body: unknown, who?: FixturePerson) =>
    app.request(`/v1/people/${id}/badge`, {
      method: "PUT",
      headers: who ? as(who, true) : { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const badgeOf = async (employeeId: string) =>
    (
      await db.sql<{ badgeId: string | null }[]>`
        SELECT badge_id AS "badgeId" FROM employees WHERE id = ${employeeId}
      `
    )[0]?.badgeId;

  describe("PUT /v1/people/:id/badge", () => {
    it("lets an admin assign a badge and audits it without the value", async () => {
      const res = await putBadge(
        a.report.employeeId,
        { badgeId: "RFID-1001" },
        a.admin,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ badgeId: "RFID-1001" });
      expect(await badgeOf(a.report.employeeId)).toBe("RFID-1001");

      const audit = await db.sql<{ metadata: unknown }[]>`
        SELECT metadata FROM audit_log
        WHERE organization_id = ${a.orgId}
          AND action = 'employee.kiosk_badge_updated'
          AND resource_id = ${a.report.employeeId}
      `;
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]!.metadata)).not.toContain("RFID-1001");
    });

    it("requires authentication", async () => {
      const res = await putBadge(a.report.employeeId, { badgeId: "RFID-1" });
      expect(res.status).toBe(401);
    });

    it("forbids employees from setting their own badge", async () => {
      const res = await putBadge(
        a.report.employeeId,
        { badgeId: "RFID-SELF" },
        a.report,
      );
      expect(res.status).toBe(403);
      expect(await badgeOf(a.report.employeeId)).toBeNull();
    });

    it("forbids a manager from setting a report's badge", async () => {
      const res = await putBadge(
        a.report.employeeId,
        { badgeId: "RFID-MGR" },
        a.manager,
      );
      expect(res.status).toBe(403);
    });

    it.each([
      ["email-shaped", { badgeId: "x@example.invalid" }],
      ["UUID-shaped", { badgeId: "1b4e28ba-2fa1-11d2-883f-0016d3cca427" }],
      ["too long", { badgeId: "a".repeat(65) }],
      ["empty", { badgeId: "" }],
      ["missing", {}],
    ])("rejects a badge that is %s with 400", async (_label, body) => {
      const res = await putBadge(a.report.employeeId, body, a.admin);
      expect(res.status).toBe(400);
    });

    it("returns 404 for an employee of another organization", async () => {
      const res = await putBadge(
        b.report.employeeId,
        { badgeId: "RFID-X" },
        a.admin,
      );
      expect(res.status).toBe(404);
      expect(await badgeOf(b.report.employeeId)).toBeNull();
    });

    it("refuses a badge already used in the same organization with 409", async () => {
      expect(
        (await putBadge(a.peer.employeeId, { badgeId: "RFID-DUP" }, a.admin))
          .status,
      ).toBe(200);
      const res = await putBadge(
        a.report.employeeId,
        { badgeId: "RFID-DUP" },
        a.admin,
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "BADGE_TAKEN" });
      expect(await badgeOf(a.report.employeeId)).toBeNull();
    });

    it("allows reassigning the employee's own current badge", async () => {
      await putBadge(a.peer.employeeId, { badgeId: "RFID-SAME" }, a.admin);
      const res = await putBadge(
        a.peer.employeeId,
        { badgeId: "RFID-SAME" },
        a.admin,
      );
      expect(res.status).toBe(200);
    });

    it("allows the same badge value in another organization", async () => {
      await putBadge(a.peer.employeeId, { badgeId: "RFID-SHARED" }, a.admin);
      const res = await putBadge(
        b.peer.employeeId,
        { badgeId: "RFID-SHARED" },
        b.admin,
      );
      expect(res.status).toBe(200);
    });
  });

  describe("DELETE /v1/people/:id/badge", () => {
    it("lets an admin clear a badge and forbids employees", async () => {
      await putBadge(a.report.employeeId, { badgeId: "RFID-CLR" }, a.admin);
      const self = await app.request(
        `/v1/people/${a.report.employeeId}/badge`,
        {
          method: "DELETE",
          headers: as(a.report),
        },
      );
      expect(self.status).toBe(403);
      const res = await app.request(`/v1/people/${a.report.employeeId}/badge`, {
        method: "DELETE",
        headers: as(a.admin),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ badgeId: null });
      expect(await badgeOf(a.report.employeeId)).toBeNull();
    });
  });

  describe("PIN reset and kiosk lookup", () => {
    const setPin = (who: FixturePerson, body: unknown) =>
      app.request(`/v1/people/${who.employeeId}/pin`, {
        method: "PATCH",
        headers: as(who, true),
        body: JSON.stringify(body),
      });

    const kiosk = (identifier: string, pin: string) =>
      app.request("/v1/time/kiosk/clock", {
        method: "POST",
        headers: { ...as(a.admin, true), "X-Forwarded-For": "203.0.113.50" },
        body: JSON.stringify({ identifier, pin, eventType: "clock_in" }),
      });

    it("keeps the admin-assigned badge when an employee resets their PIN", async () => {
      await putBadge(a.report.employeeId, { badgeId: "RFID-KEEP" }, a.admin);
      const res = await setPin(a.report, { pin: "4821" });
      expect(res.status).toBe(200);
      expect(await badgeOf(a.report.employeeId)).toBe("RFID-KEEP");
    });

    it("ignores a badgeId sent with a self PIN reset", async () => {
      const res = await setPin(a.report, { pin: "4821", badgeId: "RFID-OWN" });
      expect(res.status).toBe(200);
      expect(await badgeOf(a.report.employeeId)).toBeNull();
    });

    it("signs in by badge as the badge's employee", async () => {
      await putBadge(a.peer.employeeId, { badgeId: "RFID-PEER" }, a.admin);
      await db.sql`
        UPDATE employees SET pin_hash = ${await hashKioskPin("2468")}
        WHERE id = ${a.peer.employeeId}
      `;
      const res = await kiosk("RFID-PEER", "2468");
      expect(res.status).toBe(200);
      const events = await db.sql`
        SELECT 1 FROM time_events
        WHERE employee_id = ${a.peer.employeeId} AND source = 'kiosk'
      `;
      expect(events.length).toBeGreaterThan(0);
    });

    it("refuses an email shared by two employees with the generic 401", async () => {
      const pinHash = await hashKioskPin("1357");
      const shared = `shared-${a.orgId.slice(0, 8)}@fixture.invalid`;
      await db.sql`
        UPDATE employees SET email = ${shared}, pin_hash = ${pinHash}
        WHERE id IN (${a.report.employeeId}, ${a.peer.employeeId})
      `;
      try {
        const res = await kiosk(shared, "1357");
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({
          code: "INVALID_CREDENTIALS",
        });
      } finally {
        await db.sql`UPDATE employees SET email = ${a.report.email} WHERE id = ${a.report.employeeId}`;
        await db.sql`UPDATE employees SET email = ${a.peer.email} WHERE id = ${a.peer.employeeId}`;
      }
    });

    it("cannot hold a badge shared by two employees, even written past the API", async () => {
      // Migration 0050 cleared legacy duplicates and added the unique index,
      // so the kiosk's fail-closed branch for a shared badge is a last resort.
      await expect(
        db.sql`
          UPDATE employees SET badge_id = 'LEGACY-DUP'
          WHERE id IN (${a.report.employeeId}, ${a.peer.employeeId})
        `,
      ).rejects.toThrow(/employees_org_badge_uidx/);
      const res = await kiosk("LEGACY-DUP", "9753");
      expect(res.status).toBe(401);
    });
  });
});
