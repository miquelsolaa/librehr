import { beforeAll, describe, expect, it } from "vitest";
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
import { isolatedRateLimitStore } from "./support/rate-limit.js";

// NOT-001 (leave): approvers are emailed when a request is made, the same
// people `/v1/approvals/pending` lists it to. The requester is emailed once a
// decision is made. Neither the request notes nor the decision comment reach
// a message.
describe("leave emails (NOT-001)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let leaveTypeId = "";
  const appUrl = "https://hr.example.invalid";
  const NOTE = "ZZ-NOTE-3381 private detail";
  const DECISION = "ZZ-DECISION-9920 comment";
  const sent: MailMessage[] = [];
  const mailPort: MailPort = {
    async sendMail(message) {
      sent.push(message);
    },
  };

  const request = async (who: FixturePerson, body: Record<string, string>) => {
    const response = await app.request("/v1/leave/requests", {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ leaveTypeId, ...body }),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return response;
  };

  const decide = async (who: FixturePerson, id: string, reason: string) => {
    const response = await app.request(`/v1/leave/requests/${id}/decide`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify({ decision: "approve", reason }),
    });
    await collectNoticeEmails(db.sql, a.orgId, sent);
    return response;
  };

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "leave-notices-a");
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
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
      ]),
      rateLimitStore: isolatedRateLimitStore(db.sql),
      mailPort,
      config: { appUrl },
    });
  });

  it("emails the people who can decide a new request, not the requester", async () => {
    const res = await request(a.report, {
      startDate: "2031-02-03",
      endDate: "2031-02-03",
      notes: NOTE,
    });
    expect(res.status).toBe(201);
    expect(sent.map((m) => m.to).sort()).toEqual(
      [a.admin.email, a.manager.email].sort(),
    );
    for (const message of sent) {
      expect(message.html).toContain(`${appUrl}/`);
      expect(message.html).toContain("/approvals");
      expect(JSON.stringify(message)).not.toContain("ZZ-NOTE");
    }
  });

  it("emails the requester once, with no decision comment, when the manager approves", async () => {
    const created = (await (
      await request(a.report, {
        startDate: "2031-03-03",
        endDate: "2031-03-03",
      })
    ).json()) as { id: string };
    sent.length = 0;

    const res = await decide(a.manager, created.id, DECISION);
    expect(res.status).toBe(200);
    expect(sent.map((m) => m.to)).toEqual([a.report.email]);
    expect(sent[0]?.html).toContain("/time-off");
    expect(JSON.stringify(sent[0])).not.toContain("ZZ-DECISION");
  });

  it("sends nothing when the same request is decided again", async () => {
    const created = (await (
      await request(a.report, {
        startDate: "2031-04-07",
        endDate: "2031-04-07",
      })
    ).json()) as { id: string };
    await decide(a.manager, created.id, "first");
    sent.length = 0;

    const again = await decide(a.admin, created.id, "second");
    expect(again.status).toBe(409);
    expect(sent).toHaveLength(0);
  });
});
