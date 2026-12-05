import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import {
  TimeCorrectionRepository,
  TimeRepository,
  withTenant,
} from "@librehr/db";
import { createApp } from "../src/app.js";
import {
  createTimeChainSigner,
  resolveTimeChainKey,
} from "../src/lib/time-chain.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-003: a correction may only reference an event of the same employee.
// A foreign or colleague's reference would make resolveCorrections throw for
// that employee's timesheet once approved, so it is refused on create and
// re-checked on approve (for pending rows stored before the check existed).
const sign = createTimeChainSigner(resolveTimeChainKey(undefined));

describe("time correction references (TIM-003)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  const events: Record<string, string> = {};

  const punch = (fixture: ScopedOrgFixture, employeeId: string) =>
    withTenant(
      db.sql,
      { organizationId: fixture.orgId, userId: fixture.admin.id },
      async (tx) =>
        (
          await new TimeRepository().appendEvent(tx, sign, {
            organizationId: fixture.orgId,
            employeeId,
            eventType: "clock_in",
            occurredAt: new Date("2026-03-02T08:00:00Z"),
            source: "web",
            actorId: fixture.admin.id,
          })
        ).id,
    );

  // Stored directly, as a row created before the create-time check would be.
  const seedPending = (
    refEventId: string | null,
    type = "clock_in",
    employeeId = a.report.employeeId,
  ) =>
    withTenant(
      db.sql,
      { organizationId: a.orgId },
      async (tx) =>
        (
          await new TimeCorrectionRepository().create(tx, {
            employeeId,
            refEventId,
            proposedEventType: type,
            proposedOccurredAt: new Date("2026-03-02T08:05:00Z"),
            reason: "Clocked in late",
          })
        ).id,
    );

  const propose = (person: ScopedOrgFixture["report"], body: object) =>
    app.request("/v1/time/corrections", {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify({
        proposedEventType: "clock_in",
        proposedOccurredAt: "2026-03-02T08:05:00Z",
        reason: "Clocked in late",
        ...body,
      }),
    });

  const decide = (
    id: string,
    decision: "approve" | "reject",
    person: ScopedOrgFixture["manager"] = a.manager,
  ) =>
    app.request(`/v1/time/corrections/${id}/decide`, {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify({ decision, reason: "Checked" }),
    });

  const statusOf = async (id: string) =>
    (
      await db.sql<{ status: string }[]>`
        SELECT status FROM time_corrections WHERE id = ${id}`
    )[0]?.status;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "tcr-a");
    b = await seedScopedOrg(db.sql, "tcr-b");
    events["own"] = await punch(a, a.report.employeeId);
    events["colleague"] = await punch(a, a.peer.employeeId);
    events["otherTenant"] = await punch(b, b.report.employeeId);
    // The RLS-enforcing role, so the cross-tenant cases exercise tenancy.
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([
        a.admin,
        a.manager,
        a.report,
        a.peer,
        a.auditor,
      ]),
    });
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /v1/time/corrections", () => {
    it("denies read-only auditors with legacy employee profiles", async () => {
      const res = await propose(a.auditor, {});
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    });

    it("accepts a reference to the caller's own event", async () => {
      const res = await propose(a.report, { refEventId: events["own"] });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ refEventId: events["own"] });
    });

    it("returns 404 for a colleague's event", async () => {
      const res = await propose(a.report, { refEventId: events["colleague"] });
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: "REF_EVENT_NOT_FOUND" });
    });

    it("answers another tenant's event exactly like an unknown id", async () => {
      const foreign = await propose(a.report, {
        refEventId: events["otherTenant"],
      });
      const unknown = await propose(a.report, { refEventId: randomUUID() });
      expect(foreign.status).toBe(404);
      expect(unknown.status).toBe(404);
      // traceId differs per request; everything else must be identical.
      const strip = async (res: Response) => {
        const { traceId: _traceId, ...rest } = (await res.json()) as Record<
          string,
          unknown
        >;
        return rest;
      };
      expect(await strip(foreign)).toEqual(await strip(unknown));
    });

    it("requires authentication", async () => {
      const res = await app.request("/v1/time/corrections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refEventId: events["own"],
          proposedEventType: "clock_in",
          proposedOccurredAt: "2026-03-02T08:05:00Z",
          reason: "Clocked in late",
        }),
      });
      expect(res.status).toBe(401);
    });

    it("requires a reference for a 'correction' event", async () => {
      const res = await propose(a.report, { proposedEventType: "correction" });
      expect(res.status).toBe(400);
    });
  });

  describe("POST /v1/time/corrections/:id/decide", () => {
    it("approves a correction of the employee's own event", async () => {
      const id = await seedPending(events["own"]!);
      const res = await decide(id, "approve");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ status: "approved" });
    });

    it("refuses to approve a stored foreign reference but still rejects it", async () => {
      const id = await seedPending(events["colleague"]!);
      const approve = await decide(id, "approve");
      expect(approve.status).toBe(409);
      expect(await approve.json()).toMatchObject({ code: "INVALID_REFERENCE" });

      const reject = await decide(id, "reject");
      expect(reject.status).toBe(200);
      expect(await reject.json()).toMatchObject({ status: "rejected" });
    });

    it("requires authentication", async () => {
      const id = await seedPending(events["own"]!);
      const res = await app.request(`/v1/time/corrections/${id}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "approve", reason: "Checked" }),
      });
      expect(res.status).toBe(401);
      expect(await statusOf(id)).toBe("pending");
    });

    it("forbids a manager deciding a correction of someone outside their reports", async () => {
      const id = await seedPending(
        events["colleague"]!,
        "clock_in",
        a.peer.employeeId,
      );
      const res = await decide(id, "approve");
      expect(res.status).toBe(403);
      expect(await statusOf(id)).toBe("pending");
    });

    it("refuses to approve a stored 'correction' without a reference", async () => {
      const id = await seedPending(null, "correction");
      const res = await decide(id, "approve");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "INVALID_REFERENCE" });
    });

    it("leaves the employee's timesheet readable", async () => {
      const schedule = await app.request("/v1/schedules/assignments", {
        method: "POST",
        headers: as(a.admin, true),
        body: JSON.stringify({
          employeeId: a.report.employeeId,
          name: "Office",
          effectiveFrom: "2026-01-01",
          minimumDailyRestHours: 12,
          rules: Array.from({ length: 7 }, (_, i) => ({
            dayOfWeek: i + 1,
            expectedHours: 8,
            breakMinutes: 0,
          })),
        }),
      });
      expect(schedule.status).toBe(201);
      const res = await app.request(
        `/v1/time/timesheet?employeeId=${a.report.employeeId}&startDate=2026-03-01&endDate=2026-03-31`,
        { headers: as(a.manager) },
      );
      expect(res.status).toBe(200);
    });
  });
});
