import { randomUUID } from "node:crypto";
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

// TIM-004 / TIM-005: roster requests are bounded (period, employees, entries,
// text), patterns come back with their own steps, and the roster reports the
// statutory night minutes of each shift from the template's real times.
describe("shift roster limits and night minutes", () => {
  let db: TestDatabase;
  let app: ReturnType<typeof createApp>;
  let a: ScopedOrgFixture;
  let eveningId = "";
  let nightId = "";
  let patternId = "";

  const post = (who: FixturePerson, path: string, body: unknown) =>
    app.request(`/v1/shifts/${path}`, {
      method: "POST",
      headers: as(who, true),
      body: JSON.stringify(body),
    });
  const get = (who: FixturePerson, path: string) =>
    app.request(`/v1/shifts/${path}`, { headers: as(who) });
  const idOf = async (res: Response) => {
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  const generate = (override: Record<string, unknown>) =>
    post(a.admin, "generate-roster", {
      patternId,
      anchorDate: "2026-03-01",
      startDate: "2026-03-01",
      endDate: "2026-03-31",
      employeeIds: [a.report.employeeId],
      ...override,
    });
  const assign = (entry: Record<string, unknown>, count = 1) =>
    post(a.admin, "assignments", {
      assignments: Array.from({ length: count }, () => ({
        employeeId: a.report.employeeId,
        date: "2026-07-01",
        shiftTemplateId: null,
        ...entry,
      })),
    });

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for this suite");
    db = database;
    await runMigrations(db.connectionString);
    a = await seedScopedOrg(db.sql, "shift-limits");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([a.admin]),
    });
    const template = (code: string, startTime: string, endTime: string) =>
      post(a.admin, "templates", {
        name: code,
        code,
        type: "night",
        startTime,
        endTime,
      }).then(idOf);
    eveningId = await template("E", "18:00", "02:00");
    nightId = await template("N", "22:00", "06:00");
    patternId = await idOf(
      await post(a.admin, "patterns", {
        name: "Two on, one off",
        cycleDays: 3,
        steps: [
          { stepOrder: 0, shiftTemplateId: eveningId },
          { stepOrder: 1, shiftTemplateId: nightId },
          { stepOrder: 2, isRest: true },
        ],
      }),
    );
  }, 60000);
  afterAll(async () => {
    if (db) await db.close();
  });

  describe("POST /v1/shifts/generate-roster", () => {
    it("generates a roster within the limits", async () => {
      const res = await generate({});
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ count: 31, daysGenerated: 31 });
    });
    it("accepts the longest period and refuses one day more", async () => {
      // 2026-03-01 to 2026-05-31 is 92 days.
      expect((await generate({ endDate: "2026-05-31" })).status).toBe(201);
      expect((await generate({ endDate: "2026-06-01" })).status).toBe(400);
    });
    it("refuses a period that ends before it starts", async () => {
      expect((await generate({ endDate: "2026-02-28" })).status).toBe(400);
    });
    it("refuses a date that is not on the calendar", async () => {
      expect((await generate({ anchorDate: "2026-02-30" })).status).toBe(400);
    });
    it("refuses no employees and more than 500 employees", async () => {
      expect((await generate({ employeeIds: [] })).status).toBe(400);
      const many = Array.from({ length: 501 }, () => randomUUID());
      expect((await generate({ employeeIds: many })).status).toBe(400);
    });
  });

  describe("POST /v1/shifts/assignments", () => {
    it("refuses more than 5000 entries", async () => {
      expect((await assign({}, 5001)).status).toBe(400);
    });
    it("refuses an unknown status and an overlong note", async () => {
      expect((await assign({ status: "x".repeat(10_000) })).status).toBe(400);
      expect((await assign({ notes: "x".repeat(501) })).status).toBe(400);
      expect(
        (await assign({ status: "confirmed", notes: "x".repeat(500) })).status,
      ).toBe(200);
    });
    it("refuses a date that is not on the calendar", async () => {
      expect((await assign({ date: "2026-13-45" })).status).toBe(400);
    });
  });

  describe("GET /v1/shifts/assignments", () => {
    const list = (startDate: string, endDate: string) =>
      get(a.admin, `assignments?startDate=${startDate}&endDate=${endDate}`);

    it("accepts 366 days and refuses 367", async () => {
      expect((await list("2026-01-01", "2027-01-01")).status).toBe(200);
      const res = await list("2026-01-01", "2027-01-02");
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "INVALID_PERIOD" });
    });
    it("refuses a period that ends before it starts", async () => {
      expect((await list("2026-03-02", "2026-03-01")).status).toBe(400);
    });
    it("refuses an end date far from the default start", async () => {
      const res = await get(a.admin, "assignments?endDate=2999-01-01");
      expect(res.status).toBe(400);
    });
    it("reports night minutes from the template's times", async () => {
      const res = await list("2026-03-01", "2026-03-03");
      expect(res.status).toBe(200);
      const rows = (await res.json()) as {
        date: string;
        shiftCode: string | null;
        nightMinutes?: number;
      }[];
      expect(
        rows.map((r) => [r.date, r.shiftCode, r.nightMinutes ?? null]),
      ).toEqual([
        // 18:00 to 02:00: four hours after 22:00.
        ["2026-03-01", "E", 240],
        ["2026-03-02", "N", 480],
        ["2026-03-03", null, null],
      ]);
    });
  });

  describe("shift definitions", () => {
    it("returns each pattern with its own steps", async () => {
      const other = await idOf(
        await post(a.admin, "patterns", {
          name: "Nights",
          cycleDays: 1,
          steps: [{ stepOrder: 0, shiftTemplateId: nightId }],
        }),
      );
      const res = await get(a.admin, "patterns");
      expect(res.status).toBe(200);
      const patterns = (await res.json()) as {
        id: string;
        steps: { stepOrder: number; shiftCode: string | null }[];
      }[];
      const codes = (id: string) =>
        patterns.find((p) => p.id === id)?.steps.map((s) => s.shiftCode);
      expect(codes(patternId)).toEqual(["E", "N", null]);
      expect(codes(other)).toEqual(["N"]);
    });
    it("refuses an oversized pattern", async () => {
      const res = await post(a.admin, "patterns", {
        name: "Too long",
        cycleDays: 367,
        steps: [],
      });
      expect(res.status).toBe(400);
    });
    it("refuses a template time that is not a time of day", async () => {
      const res = await post(a.admin, "templates", {
        name: "Bad",
        code: "B",
        startTime: "99:99",
        endTime: "06:00",
      });
      expect(res.status).toBe(400);
    });
  });
});
