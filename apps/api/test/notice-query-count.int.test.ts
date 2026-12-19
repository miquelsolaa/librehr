import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { LeaveRepository, withTenant } from "@librehr/db";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import type { MailMessage, MailPort } from "../src/ports/mail.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";
import { collectNoticeEmails } from "./support/drain-notice-outbox.js";

// Audit findings 23 and 86 (NOT-001): working out who hears about a new leave
// request or time correction ran several queries per organization member
// inside the submission transaction. The number of queries must not grow
// with the organization.
describe("notice recipients cost a fixed number of queries", () => {
  let db: TestDatabase;
  let counted: postgres.Sql;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";
  let queries = 0;
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  /** Adds `count` admins (approvers) and `count` plain employees. */
  async function addMembers(count: number): Promise<void> {
    for (let i = 0; i < count * 2; i++) {
      const userId = randomUUID();
      const role = i % 2 === 0 ? "admin" : "employee";
      const email = `extra-${userId.slice(0, 8)}@fixture.invalid`;
      await db.sql`INSERT INTO users (id, email, name)
        VALUES (${userId}, ${email}, 'Fixture extra')`;
      await db.sql`INSERT INTO memberships (organization_id, user_id, role)
        VALUES (${a.orgId}, ${userId}, ${role})`;
      await db.sql`INSERT INTO employees
          (organization_id, user_id, first_name, last_name, email)
        VALUES (${a.orgId}, ${userId}, 'Fixture', 'Extra', ${email})`;
    }
  }

  async function countQueries(
    who: FixturePerson,
    path: string,
    body: Record<string, unknown>,
  ): Promise<number> {
    queries = 0;
    const res = await app.request(path, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });
    const used = queries;
    expect(res.status).toBe(201);
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return used;
  }

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "notice-query-count");
    leaveTypeId = await withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new LeaveRepository().createLeaveType(tx, {
            name: "Vacation",
            code: "VAC",
          })
        ).id,
    );
    // The application role's connection, with every statement counted.
    const o = (await db.appSql()).options;
    counted = postgres({
      host: o.host,
      port: o.port,
      database: o.database ?? undefined,
      user: o.user,
      password: typeof o.pass === "string" ? o.pass : undefined,
      max: 2,
      idle_timeout: 5,
      debug: () => {
        queries++;
      },
    });
    app = createApp({
      sql: counted,
      authPort: fixtureAuthPort([a.admin, a.manager, a.report, a.peer]),
      mailPort,
      config: { appUrl: "https://hr.example.invalid" },
    });
  }, 60000);

  afterAll(async () => {
    await counted?.end();
    if (db) await db.close();
  });

  it("does not grow with the members when a leave request is submitted", async () => {
    const leave = (startDate: string) =>
      countQueries(a.report, "/v1/leave/requests", {
        leaveTypeId,
        startDate,
        endDate: startDate,
      });
    await leave("2031-02-03"); // warm caches (session, settings)
    await addMembers(5);
    const small = await leave("2031-02-04");
    await addMembers(15);
    sent.length = 0;
    const large = await leave("2031-02-05");
    expect(large).toBe(small);
    // Every approver is still emailed: 16 extra admins plus the fixture ones.
    expect(sent.map((m) => m.to)).toContain(a.manager.email);
    expect(sent.map((m) => m.to)).toContain(a.admin.email);
    expect(sent).toHaveLength(22);
  });

  it("does not grow with the members when a time correction is submitted", async () => {
    const correction = (proposedOccurredAt: string) =>
      countQueries(a.report, "/v1/time/corrections", {
        proposedEventType: "clock_in",
        proposedOccurredAt,
        reason: "Forgot to clock in",
      });
    await correction("2026-03-03T08:00:00.000Z");
    const small = await correction("2026-03-04T08:00:00.000Z");
    await addMembers(10);
    const large = await correction("2026-03-05T08:00:00.000Z");
    expect(large).toBe(small);
  });
});
