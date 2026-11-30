import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import type { AuthUser, ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { hashPassword } from "../src/lib/password.js";
import type { AuthPort, AuthSession } from "../src/ports/auth.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import type { InvitationRateLimits } from "../src/routes/invitation-rate-limits.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

/** Sessions are handed out directly; sign-in is not under test here. */
class SessionAuthPort implements AuthPort {
  private sessions = new Map<string, AuthSession>();

  async verifyCredentials(): Promise<AuthUser | null> {
    return null;
  }
  async createSession(user: AuthUser): Promise<AuthSession> {
    const session: AuthSession = {
      user,
      token: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 3_600_000),
    };
    this.sessions.set(session.token, session);
    return session;
  }
  async getSession(token: string): Promise<AuthSession | null> {
    return this.sessions.get(token) ?? null;
  }
  async revokeSession(token: string): Promise<void> {
    this.sessions.delete(token);
  }
}

// AUTH-001 (every auth endpoint is rate-limited) and AUTH-005 (invitations):
// creating an invitation sends an email, and lookup and accept need no
// session; accept even checks an existing account's password.
describe("invitation rate limits (AUTH-001, AUTH-005)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  const authPort = new SessionAuthPort();

  const orgA = "a9460000-0000-0000-0000-00000000000a";
  const orgB = "a9460000-0000-0000-0000-00000000000b";
  const deptA = "d9460000-0000-0000-0000-00000000000a";
  const adminA1 = "c9460000-0000-0000-0000-000000000001";
  const adminA2 = "c9460000-0000-0000-0000-000000000002";
  const employeeA = "c9460000-0000-0000-0000-000000000003";
  const existing = "c9460000-0000-0000-0000-000000000004";
  const emailOf = (id: string) => `${id.slice(-1)}-invrl@example.invalid`;
  const password = "invite-password-123";
  const appUrl = "https://hr.example.invalid";

  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  const user = (
    id: string,
    role: AuthUser["role"],
    organizationId = orgA,
  ): AuthUser => ({
    id,
    email: emailOf(id),
    name: "Test",
    role,
    organizationId,
  });
  const sessionOf = async (u: AuthUser) =>
    (await authPort.createSession(u)).token;

  /** An app with its own counters and the given limits. */
  const appWith = (rateLimits: Partial<InvitationRateLimits>) =>
    createApp({
      sql: db.appSql,
      authPort,
      mailPort,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      trustProxy: 1,
      rateLimits: { invitations: rateLimits },
      config: { appUrl },
    });
  type App = ReturnType<typeof appWith>;

  const send = (
    app: App,
    method: "GET" | "POST",
    path: string,
    options: { body?: unknown; ip?: string; session?: string } = {},
  ) =>
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": options.ip ?? crypto.randomUUID(),
        ...(options.session
          ? { Cookie: `librehr_session=${options.session}` }
          : {}),
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
    });
  const invite = (app: App, session: string, ip?: string) =>
    send(app, "POST", "/v1/invitations", {
      session,
      ...(ip ? { ip } : {}),
      body: {
        email: `${crypto.randomUUID()}@example.invalid`,
        role: "employee",
        departmentId: deptA,
      },
    });
  const codeOf = async (res: Response) =>
    ((await res.json()) as ProblemDetails).code;
  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(res.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await codeOf(res)).toBe("RATE_LIMIT_EXCEEDED");
  };

  /** A pending invitation to `email` in `org`; returns its raw token. */
  const seedInvitation = async (org: string, email: string) => {
    const token = crypto.randomBytes(32).toString("hex");
    await withTenant(
      db.adminSql,
      { organizationId: org },
      (tx) => tx`INSERT INTO invitations (email, role, token, expires_at)
        VALUES (${email}, 'employee', ${hashBearerToken(token)},
          now() + interval '1 day')`,
    );
    return token;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for invitation tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);

    const sql = db.adminSql;
    await sql`INSERT INTO organizations (id, name, slug, timezone) VALUES
      (${orgA}, 'Invite A', 'invite-rl-a', 'Europe/Madrid'),
      (${orgB}, 'Invite B', 'invite-rl-b', 'Europe/Madrid')`;
    await sql`INSERT INTO departments (id, organization_id, name)
      VALUES (${deptA}, ${orgA}, 'People')`;
    const hash = await hashPassword(password);
    for (const id of [adminA1, adminA2, employeeA, existing]) {
      await sql`INSERT INTO users (id, email, name, password_hash)
        VALUES (${id}, ${emailOf(id)}, 'Test User', ${hash})`;
    }
    await withTenant(sql, { organizationId: orgA }, async (tx) => {
      for (const [id, role] of [
        [adminA1, "admin"],
        [adminA2, "admin"],
        [employeeA, "employee"],
        [existing, "employee"],
      ] as const) {
        await tx`INSERT INTO memberships (organization_id, user_id, role)
          VALUES (${orgA}, ${id}, ${role})`;
      }
    });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  describe("POST /v1/invitations", () => {
    it("caps invitations per user, whatever the address, and sends no extra email", async () => {
      const app = appWith({ create: { windowMs: 60_000, max: 2 } });
      const session = await sessionOf(user(adminA1, "admin"));
      const before = sent.length;

      expect((await invite(app, session)).status).toBe(201);
      expect((await invite(app, session)).status).toBe(201);
      expect(sent.length - before).toBe(2);

      // A fresh address does not reset the user's budget.
      await expect429(await invite(app, session, "192.0.2.77"));
      expect(sent.length - before).toBe(2);

      // Another admin of the same organization keeps their own budget.
      const other = await sessionOf(user(adminA2, "admin"));
      expect((await invite(app, other)).status).toBe(201);
    });

    it("still answers 401, 403 and 400 below the limit", async () => {
      const app = appWith({ create: { windowMs: 60_000, max: 5 } });
      const unauthenticated = await send(app, "POST", "/v1/invitations", {
        body: { email: "x@example.invalid", role: "employee" },
      });
      expect(unauthenticated.status).toBe(401);

      const employee = await sessionOf(user(employeeA, "employee"));
      const forbidden = await invite(app, employee);
      expect(forbidden.status).toBe(403);

      const admin = await sessionOf(user(adminA1, "admin"));
      const invalid = await send(app, "POST", "/v1/invitations", {
        session: admin,
        body: { email: "not-an-email", role: "employee" },
      });
      expect(invalid.status).toBe(400);
      expect(await codeOf(invalid)).toBe("VALIDATION_FAILED");
    });
  });

  describe("GET /v1/invitations/:token", () => {
    it("limits lookups per client address", async () => {
      const app = appWith({ lookup: { windowMs: 60_000, max: 2 } });
      const ip = "198.51.100.10";
      const guess = () => crypto.randomBytes(32).toString("hex");
      for (let i = 0; i < 2; i++) {
        const res = await send(app, "GET", `/v1/invitations/${guess()}`, {
          ip,
        });
        expect(res.status).toBe(404);
      }
      await expect429(
        await send(app, "GET", `/v1/invitations/${guess()}`, { ip }),
      );

      // Another address is unaffected, and a real token still resolves.
      const token = await seedInvitation(orgA, "lookup@example.invalid");
      const res = await send(app, "GET", `/v1/invitations/${token}`, {
        ip: "198.51.100.11",
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ orgName: "Invite A" });
    });
  });

  describe("POST /v1/invitations/accept", () => {
    it("limits acceptances per client address", async () => {
      const app = appWith({ accept: { windowMs: 60_000, max: 2 } });
      const ip = "198.51.100.20";
      const attempt = () =>
        send(app, "POST", "/v1/invitations/accept", {
          ip,
          body: {
            token: crypto.randomBytes(32).toString("hex"),
            name: "Guess",
            password,
          },
        });
      expect((await attempt()).status).toBe(400);
      expect((await attempt()).status).toBe(400);
      await expect429(await attempt());
      // An invalid body counts too: the limit runs before validation.
      await expect429(
        await send(app, "POST", "/v1/invitations/accept", { ip, body: {} }),
      );
    });

    it("bounds password guesses against one invitation from rotating addresses", async () => {
      const app = appWith({
        accept: { windowMs: 60_000, max: 100 },
        acceptToken: { windowMs: 60_000, max: 2 },
      });
      // An invitation for an account that already exists: accepting checks
      // its password.
      const token = await seedInvitation(orgB, emailOf(existing));
      const guess = (guessed: string) =>
        send(app, "POST", "/v1/invitations/accept", {
          body: { token, name: "Guess", password: guessed },
        });
      const first = await guess("wrong-password-1");
      expect(first.status).toBe(401);
      expect(await codeOf(first)).toBe("INVALID_CREDENTIALS");
      expect((await guess("wrong-password-2")).status).toBe(401);
      // Each guess came from a new address; the token's bucket still holds.
      await expect429(await guess(password));

      const [membership] = await db.adminSql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM memberships
        WHERE user_id = ${existing} AND organization_id = ${orgB}`;
      expect(membership!.count).toBe(0);

      // Another invitation has its own bucket.
      const otherToken = await seedInvitation(orgB, "newcomer@example.invalid");
      const accepted = await send(app, "POST", "/v1/invitations/accept", {
        body: { token: otherToken, name: "New Comer", password },
      });
      expect(accepted.status).toBe(200);
    });

    it("joins the inviting organization only", async () => {
      const app = appWith({});
      const email = "cross-tenant@example.invalid";
      const token = await seedInvitation(orgB, email);
      const res = await send(app, "POST", "/v1/invitations/accept", {
        body: { token, name: "Cross Tenant", password },
      });
      expect(res.status).toBe(200);
      const memberships = await db.adminSql<{ organization_id: string }[]>`
        SELECT m.organization_id FROM memberships m
        JOIN users u ON u.id = m.user_id WHERE u.email = ${email}`;
      expect(memberships).toEqual([{ organization_id: orgB }]);
    });
  });
});
