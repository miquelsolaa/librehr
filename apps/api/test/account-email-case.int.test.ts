import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import postgres from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { hashPassword, verifyPassword } from "../src/lib/password.js";
import { recoverAccount } from "../src/lib/recover-account.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// Finding 51 (AUTH-001): an address matches its account whatever its case.
describe("account email case (AUTH-001)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;

  const org = "a9810000-0000-0000-0000-00000000000a";
  const ana = "c9810000-0000-0000-0000-000000000001";
  const password = "case-password-123";

  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for auth tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    const sql = db.adminSql;
    await sql`INSERT INTO organizations (id, name, slug, timezone)
      VALUES (${org}, 'Case', 'case-a', 'Europe/Madrid')`;
    const hash = await hashPassword(password);
    await sql`INSERT INTO users (id, email, name, password_hash, email_verified)
      VALUES (${ana}, 'ana.case@example.invalid', 'Ana', ${hash}, true)`;
    await withTenant(sql, { organizationId: org }, async (tx) => {
      await tx`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${org}, ${ana}, 'employee')`;
    });
    app = createApp({
      sql: db.appSql,
      authPort: new BetterAuthAdapter(db.appSql),
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      mailPort,
      sessionSecret: "a-secure-test-secret-with-at-least-32-characters",
      trustProxy: 1,
      config: { appUrl: "https://hr.example.invalid" },
      passwordReset: { maxLinksPerAccountPerHour: 1000 },
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("signs in with the address typed in another case", async () => {
    for (const email of [
      "Ana.Case@Example.INVALID",
      "  ana.case@example.invalid ",
    ]) {
      const res = await post("/v1/auth/sign-in", { email, password });
      expect(res.status, email).toBe(200);
    }
  });

  it("still refuses a wrong password", async () => {
    const res = await post("/v1/auth/sign-in", {
      email: "ANA.CASE@example.invalid",
      password: "wrong-password-1",
    });
    expect(res.status).toBe(401);
  });

  it("sends a reset link for the address typed in another case", async () => {
    const before = sent.length;
    const res = await post("/v1/auth/password-reset", {
      email: "Ana.CASE@example.invalid",
      locale: "en",
    });
    expect(res.status).toBe(202);
    await vi.waitFor(() => {
      expect(
        sent.slice(before).some((m) => m.to === "ana.case@example.invalid"),
      ).toBe(true);
    });
  });

  it("recovers an account from the operator CLI in any case", async () => {
    // The command connects as the schema owner (DATABASE_MIGRATION_URL).
    const owner = postgres(db.ownerConnectionString, {
      max: 1,
      onnotice: () => {},
    });
    try {
      expect(
        await recoverAccount(
          owner,
          "ANA.case@Example.invalid",
          "recovered-password-1",
        ),
      ).toBe(true);
    } finally {
      await owner.end();
    }
    const [row] = await db.adminSql<{ hash: string }[]>`
      SELECT password_hash AS hash FROM users WHERE id = ${ana}`;
    expect(
      await verifyPassword("recovered-password-1", row?.hash ?? null),
    ).toBe(true);
  });
});
