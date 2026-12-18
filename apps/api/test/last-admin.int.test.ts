import crypto, { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword } from "../src/lib/password.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// Finding 16: terminating or demoting the organization's last active admin
// would leave nobody able to invite people or change settings, with no way
// back. Both answer 409 LAST_ADMIN and change nothing.
describe("last-admin protection", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let solo: ScopedOrgFixture;
  let pair: ScopedOrgFixture;
  // One active admin plus two inactive ones: expired access, and a
  // termination dated in the future. Neither counts.
  let lapsed: ScopedOrgFixture;
  let secondAdmin: { id: string; employeeId: string };
  const password = "last-admin-password-1";

  const openSession = (userId: string, orgId: string) => db.sql`
    INSERT INTO sessions (user_id, token, expires_at, organization_id)
    VALUES (${userId}, ${hashBearerToken(userId)}, now() + interval '1 hour', ${orgId})`;
  const terminate = (actor: string, employeeId: string, date: string) =>
    app.request(`/v1/employees/${employeeId}/terminate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${actor}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        terminationDate: date,
        terminationReason: "other",
      }),
    });
  const statusOf = async (employeeId: string) =>
    (
      await db.sql<{ status: string }[]>`
        SELECT status FROM employees WHERE id = ${employeeId}`
    )[0]?.status;
  const roleOf = async (orgId: string, userId: string) =>
    (
      await db.sql<{ role: string }[]>`
        SELECT role FROM memberships
        WHERE organization_id = ${orgId} AND user_id = ${userId}`
    )[0]?.role;
  const today = () => new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    solo = await seedScopedOrg(db.sql, "last-admin-solo");
    pair = await seedScopedOrg(db.sql, "last-admin-pair");
    secondAdmin = { id: randomUUID(), employeeId: randomUUID() };
    await db.sql`INSERT INTO users (id, email, name, password_hash, email_verified)
      VALUES (${secondAdmin.id}, ${`second-${secondAdmin.id.slice(0, 8)}@fixture.invalid`},
        'Second admin', ${await hashPassword(password)}, true)`;
    await db.sql`INSERT INTO memberships (organization_id, user_id, role)
      VALUES (${pair.orgId}, ${secondAdmin.id}, 'admin')`;
    await db.sql`INSERT INTO employees (id, organization_id, user_id, first_name, last_name, email)
      VALUES (${secondAdmin.employeeId}, ${pair.orgId}, ${secondAdmin.id}, 'Second', 'Admin',
        'second-admin@fixture.invalid')`;
    lapsed = await seedScopedOrg(db.sql, "last-admin-lapsed");
    for (const kind of ["expired", "leaving"] as const) {
      const id = randomUUID();
      await db.sql`INSERT INTO users (id, email, name, password_hash, email_verified)
        VALUES (${id}, ${`${kind}-${id.slice(0, 8)}@fixture.invalid`},
          'Inactive admin', ${await hashPassword(password)}, true)`;
      await db.sql`INSERT INTO memberships (organization_id, user_id, role, access_expires_at)
        VALUES (${lapsed.orgId}, ${id}, 'admin',
          ${kind === "expired" ? new Date(Date.now() - 86_400_000) : null})`;
      await db.sql`INSERT INTO employees
        (organization_id, user_id, first_name, last_name, email, status, termination_date)
        VALUES (${lapsed.orgId}, ${id}, 'Inactive', 'Admin', ${`${kind}@fixture.invalid`},
          ${kind === "leaving" ? "terminated" : "active"},
          ${kind === "leaving" ? "2099-12-31" : null})`;
    }
    for (const [user, org] of [
      [lapsed.admin.id, lapsed.orgId],
      [solo.admin.id, solo.orgId],
      [solo.manager.id, solo.orgId],
      [pair.admin.id, pair.orgId],
      [secondAdmin.id, pair.orgId],
    ] as const) {
      await openSession(user, org);
    }
    const sql = await db.appSql();
    app = createApp({
      sql,
      authPort: new BetterAuthAdapter(sql),
      rateLimitStore: isolatedRateLimitStore(sql),
      sessionSecret: "last-admin-secret-with-at-least-32-characters",
      trustProxy: 1,
      config: { appUrl: "https://last-admin.example.invalid" },
    });
  }, 120000);
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /v1/employees/:id/terminate", () => {
    it("refuses the only admin terminating themselves", async () => {
      const res = await terminate(
        solo.admin.id,
        solo.admin.employeeId,
        today(),
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "LAST_ADMIN" });
      expect(await statusOf(solo.admin.employeeId)).not.toBe("terminated");
      // Still signed in: nothing was revoked.
      const me = await app.request("/v1/me", {
        headers: { Authorization: `Bearer ${solo.admin.id}` },
      });
      expect(me.status).toBe(200);
    });

    it("refuses a future-dated termination of the only admin too", async () => {
      const res = await terminate(
        solo.admin.id,
        solo.admin.employeeId,
        "2099-01-31",
      );
      expect(res.status).toBe(409);
      expect(await statusOf(solo.admin.employeeId)).not.toBe("terminated");
    });

    it("still lets the admin terminate other members", async () => {
      const res = await terminate(solo.admin.id, solo.peer.employeeId, today());
      expect(res.status).toBe(200);
    });

    it("still refuses a non-admin before looking at admins (403)", async () => {
      const res = await terminate(
        solo.manager.id,
        solo.admin.employeeId,
        today(),
      );
      expect(res.status).toBe(403);
    });

    it("lets one of two admins go, then protects the one left", async () => {
      const first = await terminate(
        pair.admin.id,
        secondAdmin.employeeId,
        "2099-06-30",
      );
      expect(first.status).toBe(200);
      // A future termination already counts: the other admin is leaving.
      const self = await terminate(
        pair.admin.id,
        pair.admin.employeeId,
        today(),
      );
      expect(self.status).toBe(409);
      expect(await self.json()).toMatchObject({ code: "LAST_ADMIN" });
    });

    it("does not count admins with expired access or a future termination", async () => {
      const res = await terminate(
        lapsed.admin.id,
        lapsed.admin.employeeId,
        today(),
      );
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "LAST_ADMIN" });
      expect(await statusOf(lapsed.admin.employeeId)).not.toBe("terminated");
    });
  });

  describe("POST /v1/invitations/accept", () => {
    const demote = async (org: ScopedOrgFixture) => {
      await db.sql`UPDATE users SET password_hash = ${await hashPassword(password)},
        email_verified = true WHERE id = ${org.admin.id}`;
      const token = crypto.randomBytes(32).toString("hex");
      await withTenant(
        db.sql,
        { organizationId: org.orgId },
        (tx) =>
          tx`INSERT INTO invitations (organization_id, email, role, token, expires_at)
          VALUES (${org.orgId}, ${org.admin.email}, 'employee',
            ${hashBearerToken(token)}, now() + interval '7 days')`,
      );
      const res = await app.request("/v1/invitations/accept", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": randomUUID(),
        },
        body: JSON.stringify({ token, name: "Fixture admin", password }),
      });
      const [invitation] = await db.sql<{ acceptedAt: Date | null }[]>`
        SELECT accepted_at AS "acceptedAt" FROM invitations
        WHERE token = ${hashBearerToken(token)}`;
      return { res, acceptedAt: invitation?.acceptedAt ?? null };
    };

    it("refuses a non-admin invitation that would demote the only admin", async () => {
      const { res, acceptedAt } = await demote(solo);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "LAST_ADMIN" });
      expect(await roleOf(solo.orgId, solo.admin.id)).toBe("admin");
      expect(acceptedAt).toBeNull();
    });

    it("refuses it too when the other admins are inactive", async () => {
      const { res, acceptedAt } = await demote(lapsed);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "LAST_ADMIN" });
      expect(await roleOf(lapsed.orgId, lapsed.admin.id)).toBe("admin");
      expect(acceptedAt).toBeNull();
    });
  });
});
