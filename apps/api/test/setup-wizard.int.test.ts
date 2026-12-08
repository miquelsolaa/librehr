import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { AuthUser, ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { logger } from "../src/middleware/logger.js";
import { deriveSetupToken } from "../src/lib/setup-token.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import type { AuthPort, AuthSession } from "../src/ports/auth.js";

class NoSessionsAuthPort implements AuthPort {
  async verifyCredentials(): Promise<AuthUser | null> {
    return null;
  }
  async createSession(user: AuthUser): Promise<AuthSession> {
    return { user, token: "unused", expiresAt: new Date() };
  }
  async getSession(): Promise<AuthSession | null> {
    return null;
  }
  async revokeSession(): Promise<void> {}
}

const wizard = (overrides: Record<string, string> = {}) => ({
  orgName: "First Org",
  orgSlug: "first-org",
  adminName: "Ada Admin",
  adminEmail: "ada@example.invalid",
  adminPassword: "first-run-password",
  defaultLocale: "es",
  timezone: "Europe/Madrid",
  legalEntityName: "First Org SL",
  legalEntityCif: "B00000000",
  locationName: "HQ",
  locationCity: "Barcelona",
  locationRegion: "Catalonia",
  ...overrides,
});

// Generated for this test only.
const SESSION_SECRET = "setup-wizard-test-secret-0123456789abcdef";
const SETUP_TOKEN = deriveSetupToken(SESSION_SECRET);

// ORG-001: the setup wizard is a first-run, all-or-nothing operation, open
// only to the holder of the operator's setup token.
describe("Setup wizard (ORG-001)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;

  const post = (
    body: unknown,
    ip = "203.0.113.1",
    token: string | null = SETUP_TOKEN,
  ) =>
    app.request("/v1/org/setup-wizard", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": ip,
        ...(token === null ? {} : { "X-Setup-Token": token }),
      },
      body: JSON.stringify(body),
    });
  const problemCode = async (res: Response) =>
    ((await res.json()) as ProblemDetails).code;
  const count = async (table: string) => {
    const [row] = await db.adminSql.unsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM ${table}`,
    );
    return row?.n ?? -1;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for integration tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    // One trusted proxy hop, so X-Forwarded-For identifies the client.
    app = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new NoSessionsAuthPort(),
      sessionSecret: SESSION_SECRET,
      trustProxy: 1,
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a request without the setup token before reading the body", async () => {
    const missing = await post(wizard(), "203.0.113.10", null);
    expect(missing.status).toBe(403);
    expect(missing.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(await problemCode(missing)).toBe("SETUP_TOKEN_INVALID");

    // Even an invalid body gets 403, not 400: no validation feedback.
    const invalid = await post({ orgName: "A" }, "203.0.113.10", null);
    expect(invalid.status).toBe(403);
    expect(await problemCode(invalid)).toBe("SETUP_TOKEN_INVALID");

    expect(await count("organizations")).toBe(0);
    expect(await count("users")).toBe(0);
  });

  it("refuses a wrong setup token", async () => {
    for (const token of [
      "",
      "wrong-token",
      `${SETUP_TOKEN}x`,
      SETUP_TOKEN.slice(1),
      deriveSetupToken("another-secret-of-at-least-32-characters"),
    ]) {
      const res = await post(wizard(), "203.0.113.11", token);
      expect(res.status).toBe(403);
      expect(await problemCode(res)).toBe("SETUP_TOKEN_INVALID");
    }
    expect(await count("organizations")).toBe(0);
  });

  it("counts wrong tokens against the per-client rate limit", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await post(wizard(), "203.0.113.12", "guess")).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 403)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // The limit holds for the right token too: the client is locked out.
    expect((await post(wizard(), "203.0.113.12")).status).toBe(429);
    expect(await count("organizations")).toBe(0);
  });

  it("stays closed when the API has neither SETUP_TOKEN nor SESSION_SECRET", async () => {
    const closed = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new NoSessionsAuthPort(),
      trustProxy: 1,
    });
    for (const headers of [
      {},
      { "X-Setup-Token": "" },
      { "X-Setup-Token": SETUP_TOKEN },
    ]) {
      const res = await closed.request("/v1/org/setup-wizard", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(wizard()),
      });
      expect(res.status).toBe(403);
    }
    expect(await count("organizations")).toBe(0);
  });

  it("accepts the operator's SETUP_TOKEN override instead of the derived token", async () => {
    const override = "operator-chosen-setup-token-0123456789";
    const overridden = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new NoSessionsAuthPort(),
      sessionSecret: SESSION_SECRET,
      setupToken: override,
      trustProxy: 1,
    });
    const send = (token: string) =>
      overridden.request("/v1/org/setup-wizard", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Setup-Token": token },
        body: JSON.stringify({ orgName: "A" }),
      });
    expect((await send(SETUP_TOKEN)).status).toBe(403);
    // Past the token check: the invalid body is now reported.
    expect((await send(override)).status).toBe(400);
  });

  it("validates the body once the token is valid", async () => {
    const res = await post({ orgName: "A" }, "203.0.113.13");
    expect(res.status).toBe(400);
    expect(await problemCode(res)).toBe("VALIDATION_FAILED");
  });

  it("refuses a time zone that is not an IANA name (ORG-001)", async () => {
    const res = await post(wizard({ timezone: "+01:00" }), "203.0.113.14");
    expect(res.status).toBe(400);
    expect(await problemCode(res)).toBe("VALIDATION_FAILED");
    expect(await count("organizations")).toBe(0);
  });

  it("leaves nothing behind when a step fails after the organization insert", async () => {
    // Force the legal-entity insert (step 2a) to fail inside the transaction.
    await db.adminSql`ALTER TABLE legal_entities
      ADD CONSTRAINT test_fail_setup CHECK (name <> 'FAIL ME')`;
    try {
      const res = await post(wizard({ legalEntityName: "FAIL ME" }));
      expect(res.status).toBe(500);
    } finally {
      await db.adminSql`ALTER TABLE legal_entities DROP CONSTRAINT test_fail_setup`;
    }
    expect(await count("organizations")).toBe(0);
    expect(await count("users")).toBe(0);
  });

  it("creates the first organization with the setup token, never logging it", async () => {
    const logged: unknown[] = [];
    for (const level of ["trace", "debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        logged.push(args);
      }) as never);
    }
    const res = await post(wizard());
    expect(res.status).toBe(200);
    expect(JSON.stringify(logged)).not.toContain(SETUP_TOKEN);
    const body = (await res.json()) as {
      success: boolean;
      organizationId: string;
    };
    expect(body.success).toBe(true);

    expect(await count("organizations")).toBe(1);
    const [membership] = await db.adminSql<{ role: string }[]>`
      SELECT role FROM memberships WHERE organization_id = ${body.organizationId}`;
    expect(membership?.role).toBe("admin");

    // The audit entry records that the token was checked, not its value.
    const [audit] = await db.adminSql<{ metadata: Record<string, unknown> }[]>`
      SELECT metadata FROM audit_log
      WHERE action = 'organization.bootstrap'
        AND organization_id = ${body.organizationId}`;
    expect(audit?.metadata["setupTokenVerified"]).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(SETUP_TOKEN);
  });

  it("returns 409 once any organization exists, even with the setup token", async () => {
    for (const overrides of [
      {},
      { orgSlug: "second-org", adminEmail: "mallory@example.invalid" },
    ]) {
      const res = await post(wizard(overrides), "203.0.113.2");
      expect(res.status).toBe(409);
      const problem = (await res.json()) as ProblemDetails;
      expect(problem.code).toBe("SETUP_ALREADY_COMPLETED");
    }
    expect(await count("organizations")).toBe(1);
    const [stranger] = await db.adminSql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM users WHERE email = 'mallory@example.invalid'`;
    expect(stranger?.n).toBe(0);
  });

  it("is rate limited per client", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await post(wizard(), "203.0.113.99")).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 409)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});
