import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getTestDatabase,
  seedScopedOrg,
  type ScopedOrgFixture,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "@librehr/db/migrate";
import { createApp } from "../src/app.js";
import { as, fixtureAuthPort } from "./support/fixture-app.js";

describe("report and integration routes (RPT-001, RPT-002, ADM-006, LEA-009)", () => {
  let db: TestDatabase;
  let org: ScopedOrgFixture;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for report route tests");
    db = database;
    await runMigrations(db.connectionString);
    org = await seedScopedOrg(db.sql, "reports-tokens");
    app = createApp({
      sql: await db.appSql(),
      authPort: fixtureAuthPort([org.admin, org.report]),
    });
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it("returns 401 when requesting the summary without a session", async () => {
    const res = await app.request("/v1/reports/summary");
    expect(res.status).toBe(401);
  });

  it("serves the summary only to admins and rejects incomplete employment data", async () => {
    const path = "/v1/reports/summary?startDate=2026-03-01&endDate=2026-03-31";
    const staff = await app.request(path, { headers: as(org.report) });
    expect(staff.status).toBe(403);
    const admin = await app.request(path, { headers: as(org.admin) });
    expect(admin.status).toBe(409);
    expect(await admin.json()).toMatchObject({
      code: "REPORT_DATA_INCOMPLETE",
    });
  });

  it("does not generate exports from placeholder payroll inputs", async () => {
    const res = await app.request(
      "/v1/reports/gestoria/export?periodYearMonth=2026-03",
      {
        headers: as(org.admin),
      },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "REPORT_UNAVAILABLE" });
  });

  it("prevents employees from downloading the gestoría export", async () => {
    const res = await app.request(
      "/v1/reports/gestoria/export?periodYearMonth=2026-03",
      {
        headers: as(org.report),
      },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  it("validates the token creation payload", async () => {
    const res = await app.request("/v1/tokens", {
      method: "POST",
      headers: as(org.admin, true),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("allows employees to download an iCalendar feed", async () => {
    const res = await app.request("/v1/calendar/feed.ics", {
      headers: as(org.report),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(await res.text()).toContain("BEGIN:VCALENDAR");
  });
});
