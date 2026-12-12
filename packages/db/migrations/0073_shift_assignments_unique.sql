-- 0073_shift_assignments_unique.sql
-- TIM-004 / TIM-005: one roster entry per organization, employee and date.
--
-- shift_assignments only had plain indexes, and ShiftRepository.assignShifts
-- did DELETE then INSERT per entry, so two concurrent writers (two managers
-- saving, a manual edit during a roster generation) could each insert a row
-- for the same employee and day. Readers then picked one of the copies.
--
-- This migration:
--
-- 1. Reduces each group of duplicates to its most recently updated row
--    (updated_at, then created_at, then id as a tie-break). That is the row
--    the time record already treated as the rostered shift
--    (ShiftRepository.listScheduledShiftsOnDate orders by updated_at DESC), so
--    what employees and managers see does not change. The removed rows are
--    older entries for the same employee and day that the kept row replaced.
--    Groups never cross tenants: the organization is part of the key. Shift
--    swaps refer to an employee and a date, not to an assignment row, so no
--    other table points at the removed rows.
-- 2. Creates the unique index shift_assignments_org_emp_date_uidx, which the
--    API of this release relies on (INSERT ... ON CONFLICT DO UPDATE).
--
-- Re-running the file is a no-op: with no duplicates left, step 1 deletes
-- nothing, and the index statement uses IF NOT EXISTS.
--
-- shift_assignments is under FORCE ROW LEVEL SECURITY, which binds the owner
-- too (see 0026), so the DELETE would see no rows without a tenant context.
-- FORCE is lifted and restored inside the same transaction (the runner wraps
-- each migration in one), as in 0032 and 0048, so no other session sees the
-- table without it.
--
-- Locks: ALTER TABLE ... NO FORCE ROW LEVEL SECURITY takes an ACCESS
-- EXCLUSIVE lock on shift_assignments that is held until the migration
-- commits, so roster reads and writes wait for the whole migration. The
-- runner's transaction also rules out CREATE INDEX CONCURRENTLY. The DELETE
-- and the index build each scan the table once (one row per employee and
-- rostered day), which is quick on typical installs; on a very large roster,
-- upgrade in a quiet window.
--
-- Rollback note: DROP INDEX shift_assignments_org_emp_date_uidx;. Removed
-- duplicates are not restored. The API of this release relies on the index
-- (ON CONFLICT), so roll the code back first.

-- 1. Keep the most recently updated entry per organization, employee and date.
ALTER TABLE "shift_assignments" NO FORCE ROW LEVEL SECURITY;
WITH "ranked" AS (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "organization_id", "employee_id", "date"
           ORDER BY "updated_at" DESC, "created_at" DESC, "id"
         ) AS "n"
  FROM "shift_assignments"
)
DELETE FROM "shift_assignments" a
USING "ranked" r
WHERE a."id" = r."id"
  AND r."n" > 1;
ALTER TABLE "shift_assignments" FORCE ROW LEVEL SECURITY;

-- 2. One roster entry per organization, employee and date.
CREATE UNIQUE INDEX IF NOT EXISTS "shift_assignments_org_emp_date_uidx"
  ON "shift_assignments" ("organization_id", "employee_id", "date");
