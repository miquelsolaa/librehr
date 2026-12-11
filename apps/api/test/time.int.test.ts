import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import type { ProblemDetails } from "@librehr/contracts";
import { createApp } from "../src/app.js";
import { isolatedRateLimitStore } from "./support/rate-limit.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

describe("Time Tracking API Integration Tests (TIM-001 - TIM-006)", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  // Seeded rows so the success paths run on the real DB under RLS: a fake
  // SQL double or a missing employee would let them pass as 404.
  let org: ScopedOrgFixture;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    org = await seedScopedOrg(db.sql, "time-int");
    app = createApp({
      sql: await db.appSql(),
      rateLimitStore: isolatedRateLimitStore(await db.appSql()),
      authPort: fixtureAuthPort([org.admin, org.peer, org.auditor]),
    });
    // A timesheet needs a working-time schedule; without one it is a 409.
    const res = await app.request("/v1/schedules/assignments", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({
        employeeId: org.peer.employeeId,
        name: "Office",
        effectiveFrom: "2026-01-01",
        minimumDailyRestHours: 12,
        rules: Array.from({ length: 7 }, (_, i) => ({
          dayOfWeek: i + 1,
          expectedHours: i < 5 ? 8 : 0,
          breakMinutes: 0,
        })),
      }),
    });
    expect(res.status).toBe(201);
  }, 60000);

  afterAll(async () => {
    if (db) {
      await db.close();
    }
  });

  const post = (path: string, who: ScopedOrgFixture["admin"], body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  it("validates clocking parameters and rejects invalid event types", async () => {
    const res = await post("/v1/time/clock", org.peer, {
      eventType: "invalid_clock_type",
    });

    expect(res.status).toBe(400);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_ERROR");
  });

  it("forbids an auditor from recording clock events (TIM-008, #107)", async () => {
    const res = await post("/v1/time/clock", org.auditor, {
      eventType: "clock_in",
    });

    expect(res.status).toBe(403);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("FORBIDDEN");
  });

  it("still lets roles holding time.clock reach the clock route (#107)", async () => {
    for (const who of [org.peer, org.admin]) {
      // An invalid body proves the permission check passed without writing.
      const res = await post("/v1/time/clock", who, {
        eventType: "invalid_clock_type",
      });
      expect(res.status).toBe(400);
    }
  });

  it("validates timesheet query parameters", async () => {
    const res = await app.request(
      "/v1/time/timesheet?startDate=invalid&endDate=2026-11-30",
      { headers: as(org.peer) },
    );

    expect(res.status).toBe(400);
    const prob = (await res.json()) as ProblemDetails;
    expect(prob.code).toBe("VALIDATION_ERROR");
  });

  it("refuses a timesheet range longer than 366 days", async () => {
    for (const range of [
      "startDate=0001-01-01&endDate=9999-12-31",
      "startDate=2025-01-01&endDate=2026-01-02",
    ]) {
      const res = await app.request(`/v1/time/timesheet?${range}`, {
        headers: as(org.peer),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as ProblemDetails).code).toBe(
        "VALIDATION_ERROR",
      );
    }
  });

  it("enforces permission check when employee attempts to view another employee's timesheet", async () => {
    const res = await app.request(
      `/v1/time/timesheet?startDate=2026-11-01&endDate=2026-11-30&employeeId=${org.report.employeeId}`,
      { headers: as(org.peer) },
    );

    expect(res.status).toBe(403);
  });

  it("validates and handles kiosk clock request (TIM-010)", async () => {
    // Missing identifier and PIN
    const invalidRes = await post("/v1/time/kiosk/clock", org.admin, {
      eventType: "clock_in",
    });
    expect(invalidRes.status).toBe(400);

    // Valid schema with unknown identifier
    const unauthRes = await post("/v1/time/kiosk/clock", org.admin, {
      identifier: "unknown@example.invalid",
      pin: "1234",
      eventType: "clock_in",
    });
    expect(unauthRes.status).toBe(401);
  });

  it("handles setting employee kiosk PIN (TIM-010)", async () => {
    const pinPath = `/v1/people/${org.peer.employeeId}/pin`;
    const patch = (body: unknown) =>
      app.request(pinPath, {
        method: "PATCH",
        headers: as(org.admin, true),
        body: JSON.stringify(body),
      });

    // Invalid PIN format (< 4 digits)
    expect((await patch({ pin: "12" })).status).toBe(400);

    // Valid PIN format
    expect((await patch({ pin: "1234", badgeId: "RFID-9942" })).status).toBe(
      200,
    );
  });

  it("handles time bank balance and entries (TIM-012)", async () => {
    // Unauthorized without credentials
    const unauthRes = await app.request("/v1/time/time-bank", {
      method: "GET",
    });
    expect(unauthRes.status).toBe(401);

    // Authenticated query for employee's time bank
    const authRes = await app.request("/v1/time/time-bank", {
      headers: as(org.peer),
    });
    expect(authRes.status).toBe(200);

    const entryRes = await post("/v1/time/time-bank/entries", org.admin, {
      employeeId: org.peer.employeeId,
      type: "overtime_accrual",
      minutes: 120,
      referenceDate: "2026-11-01",
      notes: "Project launch overtime",
    });
    expect(entryRes.status).toBe(201);
  });

  it("allows labour inspector / auditor role to view timesheets (TIM-008)", async () => {
    const res = await app.request(
      `/v1/time/timesheet?startDate=2026-11-01&endDate=2026-11-30&employeeId=${org.peer.employeeId}`,
      { headers: as(org.auditor) },
    );

    expect(res.status).toBe(200);
  });
});
