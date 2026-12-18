import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { TimeRepository, withTenant } from "@librehr/db";
import { createTimeChainSigner } from "../src/lib/time-chain.js";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

const KEY = "api_test_time_chain_key_at_least_32_chars";

// TIM-001 offline queue: a client-dated punch, or the correction it becomes
// once it is older than the clock tolerance, is recorded once however many
// times the client resends it. The hash chain stays append-only and linear.
describe("idempotent replay of client-dated punches (TIM-001, TIM-003)", () => {
  let db: TestDatabase;
  let a: ScopedOrgFixture;
  let b: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for time tests");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "replay-a");
    b = await seedScopedOrg(db.sql, "replay-b");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.report, a.peer, a.auditor, b.report]),
      timeChainKey: KEY,
    });
  }, 90000);

  afterAll(async () => {
    if (db) await db.close();
  });

  const post = (path: string, body: unknown, person: FixturePerson) =>
    app.request(`/v1${path}`, {
      method: "POST",
      headers: as(person, true),
      body: JSON.stringify(body),
    });

  const chainOf = (employeeId: string) =>
    db.sql<{ seq: number; prevHash: string | null; hash: string }[]>`
      SELECT seq::int as seq, prev_hash as "prevHash", hash
      FROM time_events WHERE employee_id = ${employeeId} AND seq IS NOT NULL
      ORDER BY seq
    `;

  it("records a replayed punch once and answers the replay with 200", async () => {
    const occurredAt = new Date(Date.now() - 20_000).toISOString();
    const body = { eventType: "clock_in", occurredAt };
    const first = await post("/time/clock", body, a.report);
    expect(first.status).toBe(201);
    const stored = (await first.json()) as { id: string; source: string };
    expect(stored.source).toBe("web");

    const replay = await post("/time/clock", body, a.report);
    expect(replay.status).toBe(200);
    expect(((await replay.json()) as { id: string }).id).toBe(stored.id);
    expect(await chainOf(a.report.employeeId)).toHaveLength(1);
  });

  it("records concurrent replays of one punch once, in a linear chain", async () => {
    const body = {
      eventType: "clock_in",
      occurredAt: new Date(Date.now() - 10_000).toISOString(),
    };
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post("/time/clock", body, a.peer)),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 201]);
    const chain = await chainOf(a.peer.employeeId);
    expect(chain).toHaveLength(1);
    expect(chain[0]!.prevHash).toBeNull();
  });

  it("still records a different instant or type as a new event", async () => {
    const occurredAt = new Date(Date.now() - 5_000).toISOString();
    const before = (await chainOf(a.report.employeeId)).length;
    expect(
      (
        await post(
          "/time/clock",
          { eventType: "break_start", occurredAt },
          a.report,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await post(
          "/time/clock",
          { eventType: "break_end", occurredAt },
          a.report,
        )
      ).status,
    ).toBe(201);
    const chain = await chainOf(a.report.employeeId);
    expect(chain).toHaveLength(before + 2);
    chain.forEach((row, i) => {
      expect(row.prevHash).toBe(i === 0 ? null : chain[i - 1]!.hash);
    });
  });

  it("keeps punches without occurredAt non-idempotent, as before", async () => {
    const before = (await chainOf(b.report.employeeId)).length;
    // Two valid punches in a row (a second clock-in would be refused, 409).
    await post("/time/clock", { eventType: "clock_in" }, b.report);
    await post("/time/clock", { eventType: "clock_out" }, b.report);
    expect(await chainOf(b.report.employeeId)).toHaveLength(before + 2);
  });

  it("never matches another tenant's identical punch", async () => {
    // Both employees are clocked out before the shared punch, so it is valid.
    expect(
      (await post("/time/clock", { eventType: "clock_out" }, a.report)).status,
    ).toBe(201);
    const body = {
      eventType: "clock_in",
      occurredAt: new Date(Date.now() + 5_000).toISOString(),
    };
    const own = await post("/time/clock", body, a.report);
    const other = await post("/time/clock", body, b.report);
    expect(own.status).toBe(201);
    expect(other.status).toBe(201);
    const otherEvent = (await other.json()) as { employeeId: string };
    expect(otherEvent.employeeId).toBe(b.report.employeeId);
  });

  it("refuses an auditor before any replay lookup", async () => {
    const res = await post(
      "/time/clock",
      { eventType: "clock_in", occurredAt: new Date().toISOString() },
      a.auditor,
    );
    expect(res.status).toBe(403);
  });

  it("recognizes an already-recorded punch after the clock window expires", async () => {
    const occurredAt = new Date("2026-03-03T08:00:00.000Z");
    const eventType = "clock_in";
    const saved = await withTenant(
      await db.appSql(),
      { organizationId: a.orgId, userId: a.report.id },
      (tx) =>
        new TimeRepository().appendEvent(tx, createTimeChainSigner(KEY), {
          organizationId: a.orgId,
          employeeId: a.report.employeeId,
          actorId: a.report.id,
          source: "web",
          eventType,
          occurredAt,
        }),
    );
    const body = { eventType, occurredAt: occurredAt.toISOString() };
    const before = await chainOf(a.report.employeeId);
    const replay = await post("/time/clock", body, a.report);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ id: saved.id });
    expect(await chainOf(a.report.employeeId)).toEqual(before);

    const otherTenant = await post("/time/clock", body, b.report);
    expect(otherTenant.status).toBe(422);
    expect(await otherTenant.json()).toMatchObject({
      code: "TIME_EVENT_OUT_OF_WINDOW",
    });
  });

  it("refuses a replay if the active account differs from the tap's owner", async () => {
    const expectedActor = { userId: a.report.id, organizationId: a.orgId };
    // After the previous test's clock-in, so it is the valid next punch.
    const occurredAt = new Date(Date.now() + 10_000).toISOString();
    const punch = { eventType: "clock_out", occurredAt, expectedActor };
    const correction = {
      proposedEventType: "clock_in",
      proposedOccurredAt: occurredAt,
      reason: "Recorded while offline",
      expectedActor,
    };

    for (const otherUser of [a.peer, b.report]) {
      const before = await chainOf(otherUser.employeeId);
      const clock = await post("/time/clock", punch, otherUser);
      const request = await post("/time/corrections", correction, otherUser);
      expect(clock.status).toBe(403);
      expect(request.status).toBe(403);
      expect(await chainOf(otherUser.employeeId)).toEqual(before);
    }
    const original = await post("/time/clock", punch, a.report);
    expect(original.status).toBe(201);
  });

  describe("correction requests", () => {
    const offlinePunch = {
      proposedEventType: "clock_in",
      proposedOccurredAt: "2026-03-03T07:58:12.345Z",
      reason: "Recorded offline on this device",
    };

    const notificationsFor = (userId: string) =>
      db.sql<{ n: number }[]>`
        SELECT count(*)::int as n FROM notifications
        WHERE user_id = ${userId} AND category = 'time_correction'
      `.then((rows) => rows[0]!.n);

    it("returns the pending request on replay without notifying again", async () => {
      const before = await notificationsFor(a.manager.id);
      const first = await post("/time/corrections", offlinePunch, a.report);
      expect(first.status).toBe(201);
      const created = (await first.json()) as { id: string };

      const replay = await post("/time/corrections", offlinePunch, a.report);
      expect(replay.status).toBe(200);
      expect(((await replay.json()) as { id: string }).id).toBe(created.id);

      const rows = await db.sql<{ n: number }[]>`
        SELECT count(*)::int as n FROM time_corrections
        WHERE employee_id = ${a.report.employeeId}
          AND proposed_occurred_at = ${offlinePunch.proposedOccurredAt}::timestamptz
      `;
      expect(rows[0]!.n).toBe(1);
      expect(await notificationsFor(a.manager.id)).toBe(before + 1);
    });

    it("lets a rejected request be proposed again", async () => {
      const body = { ...offlinePunch, proposedEventType: "clock_out" };
      const first = (await (
        await post("/time/corrections", body, a.report)
      ).json()) as { id: string };
      await db.sql`
        UPDATE time_corrections SET status = 'rejected', decided_at = now()
        WHERE id = ${first.id}
      `;
      const again = await post("/time/corrections", body, a.report);
      expect(again.status).toBe(201);
      expect(((await again.json()) as { id: string }).id).not.toBe(first.id);
    });

    it("does not match another employee's identical request", async () => {
      const res = await post("/time/corrections", offlinePunch, a.peer);
      expect(res.status).toBe(201);
    });

    it("still validates the body", async () => {
      const res = await post(
        "/time/corrections",
        { ...offlinePunch, reason: "x" },
        a.report,
      );
      expect(res.status).toBe(400);
    });
  });
});
