import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { hashKioskPin } from "@librehr/core";
import { ROLE_PERMISSIONS } from "@librehr/contracts";
import { InvitationRepository, hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword } from "../src/lib/password.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// TIM-010, ADR 0005: the kiosk device role. A shared tablet signs in with an
// account whose only permission is time.kiosk, so an unattended device holds
// no HR access. Runs on the real session lookup (BetterAuthAdapter) and the
// RLS-bound runtime role, like production.
const PIN = "7391";

describe("kiosk device role (TIM-010)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let kioskA: string;
  let kioskB: string;

  /** A device account: a user and a time-boxed kiosk membership, no employee. */
  const seedKiosk = async (orgId: string, label: string) => {
    const id = randomUUID();
    await db.sql`
      INSERT INTO users (id, email, name)
      VALUES (${id}, ${`${label}-${id.slice(0, 8)}@fixture.invalid`}, 'Fixture kiosk')`;
    await db.sql`
      INSERT INTO memberships (organization_id, user_id, role, access_expires_at)
      VALUES (${orgId}, ${id}, 'kiosk', now() + interval '30 days')`;
    return id;
  };
  /** Sessions are written by the setup role (TEN-1, 0057); the token is the user id. */
  const openSession = (userId: string, orgId: string) => db.sql`
    INSERT INTO sessions (user_id, token, expires_at, organization_id)
    VALUES (${userId}, ${hashBearerToken(userId)}, now() + interval '1 hour', ${orgId})`;

  const call = (
    who: string | null,
    method: string,
    path: string,
    body?: unknown,
  ) =>
    app.request(path, {
      method,
      headers: {
        ...(who ? { Authorization: `Bearer ${who}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const clock = (identifier: string, pin = PIN) => ({
    identifier,
    pin,
    eventType: "clock_in",
  });
  const count = async (query: Promise<{ n: number }[]>) =>
    (await query)[0]?.n ?? -1;
  const localDay = async (offset: number) => {
    const [row] = await db.sql<{ d: string }[]>`
      SELECT ((now() AT TIME ZONE 'Europe/Madrid')::date + ${offset}::int)::text AS d`;
    return row?.d ?? "";
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "kiosk-a");
    b = await seedScopedOrg(db.sql, "kiosk-b");
    kioskA = await seedKiosk(a.orgId, "kiosk-a");
    kioskB = await seedKiosk(b.orgId, "kiosk-b");
    for (const [userId, orgId] of [
      [kioskA, a.orgId],
      [kioskB, b.orgId],
      [a.admin.id, a.orgId],
      [a.report.id, a.orgId],
    ] as const) {
      await openSession(userId, orgId);
    }
    const hash = await hashKioskPin(PIN);
    // Both tenants' reports share the PIN: a cross-tenant punch would pass
    // the PIN check if the lookup ever found the other tenant's row.
    await db.sql`
      UPDATE employees SET pin_hash = ${hash}, pin_salt = NULL
      WHERE id IN (${a.report.employeeId}, ${b.report.employeeId})`;
    const sql = await db.appSql();
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
    });
  }, 120000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("holds time.kiosk and nothing else", () => {
    expect(ROLE_PERMISSIONS["kiosk"]).toEqual([
      { permission: "time.kiosk", scope: "organization" },
    ]);
  });

  describe("POST /v1/time/kiosk/clock", () => {
    it("returns 401 without a session", async () => {
      const res = await call(null, "POST", "/v1/time/kiosk/clock", clock("x"));
      expect(res.status).toBe(401);
    });

    it("lets a kiosk session clock an employee in by identifier and PIN", async () => {
      const res = await call(
        kioskA,
        "POST",
        "/v1/time/kiosk/clock",
        clock(a.report.email),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        success: true,
        eventType: "clock_in",
        newStatus: "clocked_in",
      });
      const [event] = await db.sql<{ source: string; actorId: string }[]>`
        SELECT source, actor_id AS "actorId" FROM time_events
        WHERE employee_id = ${a.report.employeeId}`;
      // The punch belongs to the employee; the device is in the audit log.
      expect(event).toMatchObject({ source: "kiosk", actorId: a.report.id });
      const audits = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM audit_log
        WHERE action = 'time.kiosk_clock' AND actor_id = ${kioskA}`);
      expect(audits).toBe(1);
    });

    it("rejects an invalid body", async () => {
      const res = await call(
        kioskA,
        "POST",
        "/v1/time/kiosk/clock",
        clock(a.report.email, "1"),
      );
      expect([400, 422]).toContain(res.status);
    });

    it("still refuses an employee session (403)", async () => {
      const res = await call(
        a.report.id,
        "POST",
        "/v1/time/kiosk/clock",
        clock(a.report.email),
      );
      expect(res.status).toBe(403);
    });

    it("keeps working for an admin session, as before", async () => {
      const res = await call(a.admin.id, "POST", "/v1/time/kiosk/clock", {
        ...clock(a.report.email),
        eventType: "clock_out",
      });
      expect(res.status).toBe(200);
    });

    it("refuses another tenant's employee, with the right PIN, like an unknown one", async () => {
      const before = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM time_events
        WHERE organization_id = ${b.orgId}`);
      for (const identifier of [b.report.email, b.report.employeeId]) {
        const foreign = await call(
          kioskA,
          "POST",
          "/v1/time/kiosk/clock",
          clock(identifier),
        );
        const unknown = await call(
          kioskA,
          "POST",
          "/v1/time/kiosk/clock",
          clock(`nobody-${randomUUID()}@fixture.invalid`),
        );
        expect(foreign.status).toBe(401);
        expect(await foreign.json()).toEqual(await unknown.json());
      }
      const after = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM time_events
        WHERE organization_id = ${b.orgId}`);
      expect(after).toBe(before);
    });
  });

  describe("everything else is closed to a kiosk session", () => {
    const refused: [string, string, unknown?][] = [
      ["GET", "/v1/employees"],
      ["GET", "/v1/employees/export"],
      ["GET", "/v1/people/org-chart"],
      ["GET", "/v1/org"],
      ["GET", "/v1/org/departments"],
      ["GET", "/v1/leave/requests"],
      ["GET", "/v1/leave/balance"],
      ["POST", "/v1/leave/requests", {}],
      ["GET", "/v1/approvals/pending"],
      ["GET", "/v1/documents"],
      ["GET", "/v1/audit"],
      ["GET", "/v1/reports/summary"],
      ["GET", "/v1/settings/security"],
      ["GET", "/v1/settings/retention"],
      ["PATCH", "/v1/settings/retention", {}],
      ["GET", "/v1/tokens"],
      ["POST", "/v1/tokens", { name: "kiosk", scopes: ["read"] }],
      ["GET", "/v1/webhooks"],
      ["GET", "/v1/auditors"],
      ["POST", "/v1/invitations", {}],
      ["GET", "/v1/notifications"],
      ["GET", "/v1/calendar/holidays"],
      ["GET", "/v1/time/current-status"],
      ["GET", "/v1/time/timesheet"],
      ["GET", "/v1/time/export"],
      ["POST", "/v1/time/clock", { eventType: "clock_in" }],
      ["GET", "/v1/edition"],
      ["GET", "/v1/some/route/added/later"],
    ];
    for (const [method, path, body] of refused) {
      it(`${method} ${path} -> 403`, async () => {
        const res = await call(kioskA, method, path, body);
        const text = await res.text();
        expect(res.status, text).toBe(403);
        expect(text).not.toContain(a.report.email);
      });
    }

    it("refuses another employee's profile and PIN (403)", async () => {
      const profile = await call(
        kioskA,
        "GET",
        `/v1/employees/${a.report.employeeId}`,
      );
      expect(profile.status).toBe(403);
      const pin = await call(
        kioskA,
        "PATCH",
        `/v1/people/${a.report.employeeId}/pin`,
        { pin: "0000" },
      );
      expect(pin.status).toBe(403);
    });

    it("refuses another tenant's rows (403, never data)", async () => {
      const res = await call(
        kioskA,
        "GET",
        `/v1/employees/${b.report.employeeId}`,
      );
      const text = await res.text();
      expect(res.status).toBe(403);
      expect(text).not.toContain(b.report.email);
    });

    it("mints no personal access token", async () => {
      const tokens = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM personal_access_tokens
        WHERE user_id = ${kioskA}`);
      expect(tokens).toBe(0);
    });
  });

  describe("session and /v1/me", () => {
    it("reports the role and its single permission", async () => {
      const res = await call(kioskA, "GET", "/v1/me");
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        user: { role: string; organizationId: string };
        permissions: string[];
      };
      expect(body.user).toMatchObject({
        role: "kiosk",
        organizationId: a.orgId,
      });
      expect(body.permissions).toEqual(["time.kiosk"]);
    });

    it("stops working when the access end date passes", async () => {
      await db.sql`
        UPDATE memberships SET access_expires_at = now() - interval '1 minute'
        WHERE user_id = ${kioskB}`;
      expect((await call(kioskB, "GET", "/v1/me")).status).toBe(401);
      const res = await call(
        kioskB,
        "POST",
        "/v1/time/kiosk/clock",
        clock(b.report.email),
      );
      expect(res.status).toBe(401);
    });

    it("cannot exist without an access end date (migration 0076)", async () => {
      await expect(
        db.sql`UPDATE memberships SET access_expires_at = NULL
               WHERE user_id = ${kioskA}`,
      ).rejects.toThrow(/memberships_kiosk_access_expiry_check/);
    });
  });

  describe("inviting a kiosk account", () => {
    it("requires an access end date and refuses a department", async () => {
      const missing = await call(a.admin.id, "POST", "/v1/invitations", {
        email: "tablet-1@fixture.invalid",
        role: "kiosk",
      });
      expect([400, 422]).toContain(missing.status);
      const [dept] = await db.sql<{ id: string }[]>`
        INSERT INTO departments (organization_id, name)
        VALUES (${a.orgId}, 'Kiosk test') RETURNING id`;
      const withDepartment = await call(a.admin.id, "POST", "/v1/invitations", {
        email: "tablet-1@fixture.invalid",
        role: "kiosk",
        accessUntil: await localDay(30),
        departmentId: dept?.id,
      });
      expect([400, 422]).toContain(withDepartment.status);
    });

    it("lets an admin invite one; managers, employees and kiosks cannot", async () => {
      const body = {
        email: "tablet-2@fixture.invalid",
        role: "kiosk",
        accessUntil: await localDay(30),
      };
      for (const who of [a.report.id, kioskA]) {
        expect((await call(who, "POST", "/v1/invitations", body)).status).toBe(
          403,
        );
      }
      const res = await call(a.admin.id, "POST", "/v1/invitations", body);
      expect(res.status).toBe(201);
      const created = (await res.json()) as {
        role: string;
        accessExpiresAt: string | null;
      };
      expect(created.role).toBe("kiosk");
      expect(created.accessExpiresAt).not.toBeNull();
    });

    it("creates a membership without an employee record on accept", async () => {
      const email = `tablet-${randomUUID().slice(0, 8)}@fixture.invalid`;
      const invite = await withTenant(
        db.sql,
        { organizationId: a.orgId },
        (tx) =>
          new InvitationRepository().create(tx, {
            email,
            role: "kiosk",
            accessExpiresAt: new Date(Date.now() + 30 * 86_400_000),
          }),
      );
      const employeesBefore = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM employees
        WHERE organization_id = ${a.orgId}`);
      const res = await call(null, "POST", "/v1/invitations/accept", {
        token: invite.token,
        name: "Warehouse tablet",
        password: "kiosk-device-password",
      });
      expect(res.status).toBe(200);
      const [member] = await db.sql<{ role: string; at: Date | null }[]>`
        SELECT m.role, m.access_expires_at AS at
        FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE u.email = ${email} AND m.organization_id = ${a.orgId}`;
      expect(member?.role).toBe("kiosk");
      expect(member?.at).not.toBeNull();
      // Not employed: no headcount, no time export row, no approver.
      const employeesAfter = await count(db.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM employees
        WHERE organization_id = ${a.orgId}`);
      expect(employeesAfter).toBe(employeesBefore);
    });

    it("never turns an employee's account into a kiosk", async () => {
      const invite = await withTenant(
        db.sql,
        { organizationId: a.orgId },
        (tx) =>
          new InvitationRepository().create(tx, {
            email: a.peer.email,
            role: "kiosk",
            accessExpiresAt: new Date(Date.now() + 30 * 86_400_000),
          }),
      );
      // The account proves its password, so only the device rule refuses.
      await db.sql`
        UPDATE users SET password_hash = ${await hashPassword("kiosk-device-password")}
        WHERE id = ${a.peer.id}`;
      const res = await call(null, "POST", "/v1/invitations/accept", {
        token: invite.token,
        name: "Fixture peer",
        password: "kiosk-device-password",
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "INVALID_INVITATION" });
      const [member] = await db.sql<{ role: string }[]>`
        SELECT role FROM memberships
        WHERE user_id = ${a.peer.id} AND organization_id = ${a.orgId}`;
      expect(member?.role).toBe("employee");
    });
  });
});
