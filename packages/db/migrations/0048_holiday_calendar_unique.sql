-- 0048_holiday_calendar_unique.sql
-- LEA-003: one holiday calendar per (organization, location, year).
--
-- holiday_calendars only had a plain index on (organization_id, location_id,
-- year), and HolidayRepository.ensureCalendarForLocation did SELECT then
-- INSERT, so two concurrent requests could each create a calendar for the
-- same location and year. Holidays were then split between the copies.
--
-- This migration:
--
-- 1. Merges each group of duplicate calendars into its oldest calendar
--    (created_at, then id as a tie-break): holidays of the newer copies are
--    moved to the oldest one. In a merged calendar, rows that repeat the same
--    day (same date, name and scope) are reduced to the oldest row, so the
--    calendar holds every distinct holiday once. The newer, now empty,
--    calendars are deleted. Groups never cross tenants: the organization is
--    part of the key.
-- 2. Creates the unique index holiday_calendars_org_loc_year_uidx and drops
--    the plain holiday_calendars_org_loc_year_idx it makes redundant (same
--    columns, same order).
--
-- Re-running the file is a no-op: with no duplicates left, step 1 touches no
-- rows, and the index statements use IF [NOT] EXISTS.
--
-- Both tables are under FORCE ROW LEVEL SECURITY, which binds the owner too
-- (see 0026), so the owner would see no rows without a tenant context. FORCE
-- is lifted and restored inside the same transaction (the runner wraps each
-- migration in one), as in 0033, so no other session sees the tables without
-- it.
--
-- Locks: CREATE INDEX takes a SHARE lock on holiday_calendars until commit
-- (writes wait, reads do not). The table holds one row per location and year,
-- so the build is short.
--
-- Rollback note: CREATE INDEX holiday_calendars_org_loc_year_idx ON
-- holiday_calendars (organization_id, location_id, year); then DROP INDEX
-- holiday_calendars_org_loc_year_uidx;. Merged calendars are not split
-- again. The API of this release relies on the index (ON CONFLICT), so roll
-- the code back first.

ALTER TABLE "holiday_calendars" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "holidays" NO FORCE ROW LEVEL SECURITY;

-- 1a. Move holidays from newer duplicates to the oldest calendar of the group.
WITH "ranked" AS (
  SELECT "id",
         first_value("id") OVER (
           PARTITION BY "organization_id", "location_id", "year"
           ORDER BY "created_at", "id"
         ) AS "keep_id"
  FROM "holiday_calendars"
)
UPDATE "holidays" h
SET "calendar_id" = r."keep_id", "updated_at" = now()
FROM "ranked" r
WHERE h."calendar_id" = r."id"
  AND r."id" <> r."keep_id";

-- 1b. In the calendars that received rows, keep one row per day (the oldest).
WITH "kept" AS (
  SELECT DISTINCT first_value("id") OVER (
           PARTITION BY "organization_id", "location_id", "year"
           ORDER BY "created_at", "id"
         ) AS "id"
  FROM "holiday_calendars"
  WHERE ("organization_id", "location_id", "year") IN (
    SELECT "organization_id", "location_id", "year"
    FROM "holiday_calendars"
    GROUP BY "organization_id", "location_id", "year"
    HAVING count(*) > 1
  )
),
"repeated" AS (
  SELECT h."id",
         row_number() OVER (
           PARTITION BY h."calendar_id", h."date", h."name", h."scope"
           ORDER BY h."created_at", h."id"
         ) AS "n"
  FROM "holidays" h
  JOIN "kept" k ON k."id" = h."calendar_id"
)
DELETE FROM "holidays" h
USING "repeated" r
WHERE h."id" = r."id"
  AND r."n" > 1;

-- 1c. Delete the newer duplicates, now empty.
WITH "ranked" AS (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "organization_id", "location_id", "year"
           ORDER BY "created_at", "id"
         ) AS "n"
  FROM "holiday_calendars"
)
DELETE FROM "holiday_calendars" c
USING "ranked" r
WHERE c."id" = r."id"
  AND r."n" > 1;

ALTER TABLE "holidays" FORCE ROW LEVEL SECURITY;
ALTER TABLE "holiday_calendars" FORCE ROW LEVEL SECURITY;

-- 2. One calendar per organization, location and year.
CREATE UNIQUE INDEX IF NOT EXISTS "holiday_calendars_org_loc_year_uidx"
  ON "holiday_calendars" ("organization_id", "location_id", "year");

DROP INDEX IF EXISTS "holiday_calendars_org_loc_year_idx";
