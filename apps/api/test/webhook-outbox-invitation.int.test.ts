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
import { insertWebhookFixture } from "@librehr/db/test-support/webhook-fixtures";
import { createApp } from "../src/app.js";
import { BetterAuthAdapter } from "../src/adapters/better-auth.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// ADM-006: accepting an invitation that creates an employee record queues
// employee.created, as librehr_app (INSERT-only on the outbox). Auditor and
// re-accepted invitations create no record and queue nothing.
describe("employee.created on invitation acceptance (ADM-006)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let app: ReturnType<typeof createApp>;
  const org = crypto.randomUUID();
  let hookId = "";

  async function invite(email: string, role: string) {
    const token = crypto.randomBytes(32).toString("hex");
    await withTenant(
      db.adminSql,
      { organizationId: org },
      (tx) =>
        tx`INSERT INTO invitations (email, role, token, expires_at, access_expires_at)
           VALUES (${email}, ${role}, ${hashBearerToken(token)}, now() + interval '1 day',
             ${role === "auditor" ? "2099-12-31" : null})`,
    );
    return token;
  }

  const accept = (token: string) =>
    app.request("/v1/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        name: "Aina Soler",
        password: "a-long-invitee-password",
      }),
    });

  const outbox = () =>
    db.adminSql<{ webhook_id: string; event: string; payload: unknown }[]>`
      SELECT webhook_id, event, payload FROM webhook_delivery_outbox`;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    await db.adminSql`INSERT INTO organizations (id, name, slug)
      VALUES (${org}, 'Hooks', ${`hooks-${org.slice(0, 8)}`})`;
    hookId = (
      await insertWebhookFixture(db.adminSql, {
        organizationId: org,
        url: "https://hooks.example.com",
        events: ["employee.created"],
      })
    ).id;
    app = createApp({
      sql: db.appSql,
      rateLimitStore: isolatedRateLimitStore(db.appSql),
      authPort: new BetterAuthAdapter(db.appSql),
      sessionSecret: "a-secure-test-secret-with-at-least-32-characters",
    });
  }, 60000);

  afterAll(async () => {
    if (db) await db.close();
    if (base) await base.close();
  });

  it("queues employee.created once for the new record, not on a re-accept", async () => {
    const email = `hook-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    expect((await accept(await invite(email, "employee"))).status).toBe(200);
    const [employee] = await db.adminSql<{ id: string }[]>`
      SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id
      WHERE u.email = ${email}`;
    expect(await outbox()).toEqual([
      {
        webhook_id: hookId,
        event: "employee.created",
        payload: { employeeId: employee!.id },
      },
    ]);
    expect((await accept(await invite(email, "manager"))).status).toBe(200);
    expect(await outbox()).toHaveLength(1);
  });

  it("queues nothing for an auditor, who gets no employee record", async () => {
    await db.adminSql`DELETE FROM webhook_delivery_outbox`;
    const email = `audit-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    expect((await accept(await invite(email, "auditor"))).status).toBe(200);
    expect(await outbox()).toEqual([]);
  });
});
