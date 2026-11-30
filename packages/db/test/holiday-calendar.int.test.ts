import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres, { type Sql } from "postgres";
import {
  createRoleSeparatedDatabase,
  getTestDatabase,
  type RoleSeparatedDatabase,
  type TestDatabase,
} from "@librehr/testing";
import { runMigrations } from "../src/migrate.js";
import { withTenant } from "../src/with-tenant.js";
import { HolidayRepository } from "../src/repositories/holiday.repository.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_0048 = fs.readFileSync(
  path.resolve(__dirname, "../migrations/0048_holiday_calendar_unique.sql"),
  "utf-8",
);

// LEA-003: one holiday calendar per (organization, location, year). Before
// 0048 ensureCalendarForLocation was SELECT-then-INSERT with no unique
// constraint, so concurrent requests could create duplicate calendars.
describe("holiday calendar uniqueness (0048)", () => {
  let base: TestDatabase;
  let db: RoleSeparatedDatabase;
  let owner: Sql;
  const holidays = new HolidayRepository();

  async function seedOrgWithLocation(
    slug: string,
  ): Promise<{ orgId: string; locationId: string }> {
    const orgId = randomUUID();
    const locationId = randomUUID();
    await db.adminSql`INSERT INTO organizations (id, name, slug) VALUES (${orgId}, ${slug}, ${slug})`;
    await db.adminSql`INSERT INTO locations (id, organization_id, name, city)
      VALUES (${locationId}, ${orgId}, 'Office', 'Girona')`;
    return { orgId, locationId };
  }

  /** A calendar row as releases before 0048 could write it: duplicates allowed. */
  async function legacyCalendar(
    orgId: string,
    locationId: string,
    year: number,
    createdAt: string,
  ): Promise<string> {
    const [row] = await db.adminSql<{ id: string }[]>`
      INSERT INTO holiday_calendars (organization_id, location_id, year, created_at)
      VALUES (${orgId}, ${locationId}, ${year}, ${createdAt}) RETURNING id`;
    return row!.id;
  }

  async function legacyHoliday(
    orgId: string,
    calendarId: string,
    date: string,
    name: string,
  ): Promise<string> {
    const [row] = await db.adminSql<{ id: string }[]>`
      INSERT INTO holidays (organization_id, calendar_id, date, name, scope)
      VALUES (${orgId}, ${calendarId}, ${date}, ${name}, 'local') RETURNING id`;
    return row!.id;
  }

  const uniqueIndexExists = async () =>
    (
      await db.adminSql<{ unique: boolean }[]>`
        SELECT i.indisunique AS unique FROM pg_index i
        JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = 'holiday_calendars_org_loc_year_uidx'`
    )[0]?.unique === true;

  beforeAll(async () => {
    const database = await getTestDatabase();
    if (!database) throw new Error("Docker is required for role tests");
    base = database;
    db = await createRoleSeparatedDatabase(base);
    await runMigrations(db.ownerConnectionString);
    owner = postgres(db.ownerConnectionString, { max: 1, onnotice: () => {} });
  }, 60000);

  afterAll(async () => {
    if (owner) await owner.end();
    if (db) await db.close();
    if (base) await base.close();
  });

  it("creates a unique index and drops the redundant plain one", async () => {
    expect(await uniqueIndexExists()).toBe(true);
    const [old] = await db.adminSql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_class
      WHERE relname = 'holiday_calendars_org_loc_year_idx'`;
    expect(old?.count).toBe(0);
  });

  it("merges duplicate calendars into the oldest, keeping every distinct holiday, idempotently", async () => {
    // State before 0048: no unique index, duplicates already stored.
    await db.adminSql`DROP INDEX holiday_calendars_org_loc_year_uidx`;

    const a = await seedOrgWithLocation("holiday-cal-a");
    const b = await seedOrgWithLocation("holiday-cal-b");
    const oldest = await legacyCalendar(
      a.orgId,
      a.locationId,
      2026,
      "2026-01-01T00:00:00Z",
    );
    const middle = await legacyCalendar(
      a.orgId,
      a.locationId,
      2026,
      "2026-01-02T00:00:00Z",
    );
    const newest = await legacyCalendar(
      a.orgId,
      a.locationId,
      2026,
      "2026-01-03T00:00:00Z",
    );
    // Other years and tenants are separate groups and stay untouched.
    const otherYear = await legacyCalendar(
      a.orgId,
      a.locationId,
      2027,
      "2026-01-04T00:00:00Z",
    );
    const otherTenant = await legacyCalendar(
      b.orgId,
      b.locationId,
      2026,
      "2026-01-05T00:00:00Z",
    );

    await legacyHoliday(a.orgId, oldest, "2026-06-24", "Sant Joan");
    // The same day in two duplicates collapses into one row.
    await legacyHoliday(a.orgId, middle, "2026-06-24", "Sant Joan");
    await legacyHoliday(a.orgId, newest, "2026-06-24", "Sant Joan");
    await legacyHoliday(a.orgId, middle, "2026-09-11", "Diada");
    await legacyHoliday(a.orgId, newest, "2026-10-29", "Sant Narcís");
    await legacyHoliday(a.orgId, otherYear, "2027-06-24", "Sant Joan");
    await legacyHoliday(b.orgId, otherTenant, "2026-06-24", "Sant Joan");

    // The runner wraps each migration in a transaction; do the same.
    await owner.begin((tx) => tx.unsafe(MIGRATION_0048));

    const calendars = await db.adminSql<{ id: string }[]>`
      SELECT id FROM holiday_calendars
      WHERE location_id IN (${a.locationId}, ${b.locationId})
      ORDER BY created_at`;
    expect(calendars.map((c) => c.id)).toEqual([
      oldest,
      otherYear,
      otherTenant,
    ]);

    const rowsOf = async (calendarId: string) =>
      (
        await db.adminSql<{ date: string; name: string }[]>`
          SELECT date::text AS date, name FROM holidays
          WHERE calendar_id = ${calendarId} ORDER BY date`
      ).map((r) => [r.date, r.name]);
    expect(await rowsOf(oldest)).toEqual([
      ["2026-06-24", "Sant Joan"],
      ["2026-09-11", "Diada"],
      ["2026-10-29", "Sant Narcís"],
    ]);
    expect(await rowsOf(otherYear)).toEqual([["2027-06-24", "Sant Joan"]]);
    expect(await rowsOf(otherTenant)).toEqual([["2026-06-24", "Sant Joan"]]);
    expect(await uniqueIndexExists()).toBe(true);

    // A second pass changes nothing.
    const snapshot = async () => [
      ...(await db.adminSql`
        SELECT h.id, h.calendar_id, h.date::text, h.name, h.scope
        FROM holidays h ORDER BY h.id`),
      ...(await db.adminSql`SELECT id FROM holiday_calendars ORDER BY id`),
    ];
    const before = await snapshot();
    await owner.begin((tx) => tx.unsafe(MIGRATION_0048));
    expect(await snapshot()).toEqual(before);
  });

  it("restores FORCE RLS on both tables", async () => {
    const forced = await db.adminSql<{ forced: boolean }[]>`
      SELECT relforcerowsecurity AS forced FROM pg_class
      WHERE relname IN ('holiday_calendars', 'holidays')`;
    expect(forced).toHaveLength(2);
    expect(forced.every((r) => r.forced)).toBe(true);
  });

  it("refuses a second calendar for the same location and year", async () => {
    const org = await seedOrgWithLocation("holiday-cal-unique");
    await legacyCalendar(
      org.orgId,
      org.locationId,
      2030,
      "2026-01-01T00:00:00Z",
    );
    await expect(
      legacyCalendar(org.orgId, org.locationId, 2030, "2026-01-02T00:00:00Z"),
    ).rejects.toThrow(/holiday_calendars_org_loc_year_uidx/);
  });

  it("returns one calendar id to concurrent callers, as the runtime role", async () => {
    const org = await seedOrgWithLocation("holiday-cal-race");
    const ensure = () =>
      withTenant(db.appSql, { organizationId: org.orgId }, (tx) =>
        holidays.ensureCalendarForLocation(tx, org.locationId, 2031),
      );
    const ids = await Promise.all(Array.from({ length: 8 }, ensure));
    expect(new Set(ids).size).toBe(1);

    const [count] = await db.adminSql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM holiday_calendars
      WHERE location_id = ${org.locationId} AND year = 2031`;
    expect(count?.count).toBe(1);

    // Later calls find the existing calendar.
    expect(await ensure()).toBe(ids[0]);
  });
});
