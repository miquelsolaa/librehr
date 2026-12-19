import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type FixturePerson,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

// TIM-004: a shift swap is decided once. A second decision (another approver,
// a double click, a stale screen) is a 409 and changes nothing: the roster is
// not swapped back and no second audit entry is written.
describe("shift swaps are decided once", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let morningId = "";
  let nightId = "";
  let day = 0;

  const post = (who: FixturePerson, path: string, body: unknown) =>
    app.request(`/v1/shifts/${path}`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });

  const decide = (who: FixturePerson, id: string, status: string) =>
    app.request(`/v1/shifts/swaps/${id}`, {
      method: "PATCH",
      headers: as(who, true),
      body: JSON.stringify({ status }),
    });

  /** Rosters report on M and peer on N on fresh dates, then requests a swap. */
  const seedSwap = async () => {
    day += 2;
    const requesterDate = `2026-05-${String(day).padStart(2, "0")}`;
    const targetDate = `2026-05-${String(day + 1).padStart(2, "0")}`;
    const assigned = await post(a.admin, "assignments", {
      assignments: [
        {
          employeeId: a.report.employeeId,
          date: requesterDate,
          shiftTemplateId: morningId,
        },
        {
          employeeId: a.peer.employeeId,
          date: targetDate,
          shiftTemplateId: nightId,
        },
      ],
    });
    expect(assigned.status).toBe(200);
    const res = await post(a.report, "swaps", {
      targetEmployeeId: a.peer.employeeId,
      requesterDate,
      targetDate,
    });
    expect(res.status).toBe(201);
    return {
      id: ((await res.json()) as { id: string }).id,
      requesterDate,
      targetDate,
    };
  };

  const rosterOf = async (employeeId: string, date: string) => {
    const rows = await db.sql<{ shift_template_id: string | null }[]>`
      SELECT shift_template_id FROM shift_assignments
      WHERE employee_id = ${employeeId} AND date = ${date}::date
    `;
    return rows.map((r) => r.shift_template_id);
  };

  const auditEntries = (swapId: string) => db.sql<
    { action: string; actor_id: string; metadata: unknown }[]
  >`
    SELECT action, actor_id, metadata FROM audit_log
    WHERE resource_type = 'shift_swap' AND resource_id = ${swapId}
  `;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "swap-once");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin, a.report]),
    });
    const template = async (code: string, type: string) => {
      const res = await post(a.admin, "templates", {
        name: code,
        code,
        type,
        startTime: type === "night" ? "22:00" : "06:00",
        endTime: type === "night" ? "06:00" : "14:00",
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };
    morningId = await template("M", "morning");
    nightId = await template("N", "night");
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  it("approves once, swaps the roster and writes one audit entry", async () => {
    const swap = await seedSwap();
    const res = await decide(a.admin, swap.id, "approved");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "approved" });
    expect(await rosterOf(a.report.employeeId, swap.requesterDate)).toEqual([
      nightId,
    ]);
    expect(await rosterOf(a.peer.employeeId, swap.targetDate)).toEqual([
      morningId,
    ]);
    const entries = await auditEntries(swap.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: "shift.swap.approved",
      actor_id: a.admin.id,
    });
    // Ids only: no names, no free-text reason.
    expect(JSON.stringify(entries[0]?.metadata)).not.toContain(a.report.name);
  });

  it("refuses a second approval and does not swap the roster back", async () => {
    const swap = await seedSwap();
    expect((await decide(a.admin, swap.id, "approved")).status).toBe(200);
    const again = await decide(a.admin, swap.id, "approved");
    expect(again.status).toBe(409);
    expect(((await again.json()) as { code: string }).code).toBe(
      "ALREADY_DECIDED",
    );
    expect(await rosterOf(a.report.employeeId, swap.requesterDate)).toEqual([
      nightId,
    ]);
    expect(await rosterOf(a.peer.employeeId, swap.targetDate)).toEqual([
      morningId,
    ]);
    expect(await auditEntries(swap.id)).toHaveLength(1);
  });

  it("does not flip a rejected swap to approved", async () => {
    const swap = await seedSwap();
    expect((await decide(a.admin, swap.id, "rejected")).status).toBe(200);
    const flip = await decide(a.admin, swap.id, "approved");
    expect(flip.status).toBe(409);
    const [row] = await db.sql<{ status: string }[]>`
      SELECT status FROM shift_swaps WHERE id = ${swap.id}
    `;
    expect(row?.status).toBe("rejected");
    expect(await rosterOf(a.report.employeeId, swap.requesterDate)).toEqual([
      morningId,
    ]);
  });

  it("lets exactly one of two concurrent approvals win", async () => {
    const swap = await seedSwap();
    const results = await Promise.all([
      decide(a.admin, swap.id, "approved"),
      decide(a.admin, swap.id, "approved"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await rosterOf(a.report.employeeId, swap.requesterDate)).toEqual([
      nightId,
    ]);
    expect(await rosterOf(a.peer.employeeId, swap.targetDate)).toEqual([
      morningId,
    ]);
    expect(await auditEntries(swap.id)).toHaveLength(1);
  });
});
