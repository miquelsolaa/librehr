import crypto from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { hashBearerToken, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { generateTotpCode, generateTotpSecret } from "@librehr/core";
import type { ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// AUTH-004 (issue #219): the break-glass guard keeps at least one admin with
// TOTP in an organization that requires SSO. Two requests that each remove
// a different break-glass admin must not both pass the check, so the guard
// locks the organization row for the rest of its transaction. Runs the real
// adapter and lookup functions on the restricted runtime role.
describe("break-glass guard serialization (AUTH-004)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;
  const secrets = new Map<string, string>();
  let seq = 0;

  const emailOf = (id: string) => `bg${id.slice(-4)}@guard.example.invalid`;

  /** One enforcing organization with two admins, both with TOTP. */
  async function seedOrg(options: { withEmployees?: boolean } = {}) {
    seq += 1;
    const n = String(seq).padStart(2, "0");
    const org = `b2190000-0000-0000-0000-0000000000${n}`;
    const admins = [
      `c2190000-0000-0000-0000-0000000001${n}`,
      `c2190000-0000-0000-0000-0000000002${n}`,
    ] as const;
    const employees = [
      `d2190000-0000-0000-0000-0000000001${n}`,
      `d2190000-0000-0000-0000-0000000002${n}`,
    ] as const;
    const sql = db.adminSql;
    await sql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, 'Guarded', ${`bg-${n}`}, 'Europe/Madrid')`;
    for (const id of admins) {
      const secret = generateTotpSecret();
      secrets.set(id, secret);
      await sql`INSERT INTO users (id, email, name, password_hash,
                                   two_factor_enabled, two_factor_secret)
        VALUES (${id}, ${emailOf(id)}, 'Test User', 'unused', true, ${secret})`;
    }
    await withTenant(sql, { organizationId: org }, async (tx) => {
      for (const [i, id] of admins.entries()) {
        await tx`INSERT INTO memberships (organization_id, user_id, role)
          VALUES (${org}, ${id}, 'admin')`;
        if (options.withEmployees)
          await tx`INSERT INTO employees
            (id, organization_id, user_id, first_name, last_name, email)
            VALUES (${employees[i]!}, ${org}, ${id}, 'Guard', 'Admin',
              ${emailOf(id)})`;
      }
    });
    await sql`INSERT INTO sso_configurations
      (organization_id, provider, client_id, client_secret, issuer_url,
       enabled, enforce_sso, allowed_domains)
      VALUES (${org}, 'generic_oidc', 'client', 'stored-secret-value',
        'https://idp.example.invalid', true, true,
        ${sql.json(["guard.example.invalid"])})`;
    return { org, admins, employees };
  }

  // SSO sessions, so no password or TOTP step is spent to authenticate.
  async function ssoSession(userId: string, org: string) {
    const token = crypto.randomBytes(32).toString("hex");
    await db.adminSql`INSERT INTO sessions
      (user_id, token, expires_at, organization_id, auth_method)
      VALUES (${userId}, ${hashBearerToken(token)}, now() + interval '1 hour',
        ${org}, 'sso')`;
    return token;
  }

  const postAs = (token: string, path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "X-Forwarded-For": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    });

  async function disable2fa(userId: string, org: string) {
    const token = await ssoSession(userId, org);
    return postAs(token, "/v1/auth/2fa/disable", {
      code: generateTotpCode(secrets.get(userId)!),
    });
  }

  async function breakGlassAdmins(org: string) {
    const [row] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.organization_id = ${org} AND m.role = 'admin'
        AND u.two_factor_enabled`;
    return row?.n ?? -1;
  }

  /**
   * Holds the organization row lock in a separate transaction, starts
   * `request`, waits until it is blocked behind that lock, then runs
   * `whileBlocked` (the competing change) and commits.
   */
  async function raceBehindOrgLock(
    org: string,
    request: () => Response | Promise<Response>,
    whileBlocked: (tx: TransactionSql) => Promise<unknown>,
  ): Promise<Response> {
    let pending: Promise<Response> | undefined;
    await db.adminSql.begin(async (tx) => {
      const [self] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT id FROM organizations WHERE id = ${org} FOR NO KEY UPDATE`;
      pending = Promise.resolve(request());
      await vi.waitFor(
        async () => {
          const [row] = await db.adminSql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
          if ((row?.n ?? 0) < 1) throw new Error("request is not blocked yet");
        },
        { timeout: 5000, interval: 20 },
      );
      await whileBlocked(tx);
    });
    return pending!;
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for auth tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    app = createApp({
      sql: db.appSql,
      authPort: new BetterAuthAdapter(db.appSql, { ssoEnforcement: true }),
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      sessionSecret: "a-secure-test-secret-with-at-least-32-characters",
      trustProxy: 1,
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("lets only one of two simultaneous 2FA disables through", async () => {
    const { org, admins } = await seedOrg();
    const responses = await Promise.all(
      admins.map((id) => disable2fa(id, org)),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const refused = responses.find((r) => r.status === 409)!;
    expect(((await refused.json()) as ProblemDetails).code).toBe(
      "SSO_BREAK_GLASS_REQUIRED",
    );
    expect(await breakGlassAdmins(org)).toBe(1);
  });

  it("re-checks a 2FA disable after a competing one commits", async () => {
    const { org, admins } = await seedOrg();
    const [first, second] = admins;
    const res = await raceBehindOrgLock(
      org,
      () => disable2fa(first, org),
      (tx) =>
        tx`UPDATE users SET two_factor_enabled = false WHERE id = ${second}`,
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as ProblemDetails).code).toBe(
      "SSO_BREAK_GLASS_REQUIRED",
    );
    // The competing change won; the refused admin keeps TOTP.
    expect(await breakGlassAdmins(org)).toBe(1);
  });

  it("re-checks a termination after a competing 2FA disable commits", async () => {
    const { org, admins, employees } = await seedOrg({ withEmployees: true });
    const [actor, target] = admins;
    const token = await ssoSession(actor, org);
    const res = await raceBehindOrgLock(
      org,
      () =>
        postAs(token, `/v1/employees/${employees[1]}/terminate`, {
          terminationDate: "2099-12-31",
          terminationReason: "voluntary_resignation",
        }),
      (tx) =>
        tx`UPDATE users SET two_factor_enabled = false WHERE id = ${actor}`,
    );
    expect(res.status).toBe(409);
    const [row] = await db.adminSql<{ status: string }[]>`
      SELECT status FROM employees WHERE user_id = ${target}`;
    expect(row?.status).not.toBe("terminated");
  });
});
