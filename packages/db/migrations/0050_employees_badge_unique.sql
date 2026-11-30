-- 0050_employees_badge_unique.sql
-- TIM-010: kiosk badges are unique per organization and never look like an
-- email or an employee id.
--
-- Until now employees.badge_id had only a plain index (0008) and employees
-- could set their own badge to any string, so two employees of one
-- organization could hold the same badge and the kiosk lookup could pick
-- either of them. The API now lets only HR/admin assign badges and validates
-- their format (BadgeIdSchema in packages/contracts). This migration makes
-- the database enforce the same rules:
--
-- 1. Clears, per organization, every badge that collides with another
--    employee's badge in the same organization (all of the colliding rows,
--    terminated employees included: there is no reliable way to tell which
--    one is legitimate) and every badge outside the allowed format (3 to 64
--    characters of [A-Za-z0-9._:-], not shaped like a UUID; "@" is outside
--    the set, so no email can match).
-- 2. Writes one audit_log row per organization where something was cleared
--    (action employee.kiosk_badge_cleared_by_migration, no actor, metadata
--    with counts only, never badge values) and RAISEs a NOTICE with totals.
-- 3. Adds the unique index employees_org_badge_uidx on
--    (organization_id, badge_id) WHERE badge_id IS NOT NULL, and the CHECK
--    constraint employees_badge_format_chk (NOT VALID, then VALIDATE).
-- 4. Drops employees_badge_idx, which the unique index replaces for the
--    kiosk lookup (badge_id = $1 implies badge_id IS NOT NULL).
--
-- RLS is forced on employees for the owner too, so the cleanup runs under
-- each organization's own app.current_org, restored afterwards (pattern of
-- 0025), with one UPDATE per organization. Writes to employees are blocked
-- for the rest of the migration transaction (SHARE ROW EXCLUSIVE; reads
-- continue) so that no duplicate can appear between the cleanup and the
-- index build.
--
-- Non-additive data change: cleared badges are lost and admins must assign
-- them again (see docs/guides/upgrading.md). Safe to re-run: a second run
-- finds nothing to clear and the index and constraint already exist.
--
-- Rollback: DROP INDEX employees_org_badge_uidx; ALTER TABLE employees DROP
-- CONSTRAINT employees_badge_format_chk; CREATE INDEX employees_badge_idx ON
-- employees (organization_id, badge_id). Cleared badge values cannot be
-- restored from the database; take them from the pre-upgrade backup.

LOCK TABLE public.employees IN SHARE ROW EXCLUSIVE MODE;

-- 1 and 2. Clean up per organization.
DO $$
DECLARE
  org record;
  previous text := current_setting('app.current_org', true);
  v_duplicates integer;
  v_invalid integer;
  total_duplicates integer := 0;
  total_invalid integer := 0;
  total_orgs integer := 0;
BEGIN
  FOR org IN SELECT id FROM public.organizations ORDER BY id LOOP
    PERFORM set_config('app.current_org', org.id::text, true);

    WITH candidates AS (
      SELECT e.id,
             NOT (
               e.badge_id ~ '^[A-Za-z0-9._:-]{3,64}$'
               AND e.badge_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             ) AS invalid,
             count(*) OVER (PARTITION BY e.badge_id) > 1 AS duplicate
      FROM public.employees e
      WHERE e.organization_id = org.id AND e.badge_id IS NOT NULL
    ),
    cleared AS (
      UPDATE public.employees e
      SET badge_id = NULL,
          updated_at = now()
      FROM candidates c
      WHERE e.id = c.id
        AND e.organization_id = org.id
        AND (c.invalid OR c.duplicate)
      RETURNING c.invalid
    )
    SELECT count(*) FILTER (WHERE invalid),
           count(*) FILTER (WHERE NOT invalid)
    INTO v_invalid, v_duplicates
    FROM cleared;

    IF v_invalid + v_duplicates > 0 THEN
      INSERT INTO public.audit_log (
        organization_id, actor_id, action, resource_type, resource_id, metadata
      ) VALUES (
        org.id,
        NULL,
        'employee.kiosk_badge_cleared_by_migration',
        'employee',
        NULL,
        jsonb_build_object(
          'migration', '0050',
          'duplicates', v_duplicates,
          'invalid', v_invalid
        )
      );
      total_duplicates := total_duplicates + v_duplicates;
      total_invalid := total_invalid + v_invalid;
      total_orgs := total_orgs + 1;
    END IF;
  END LOOP;

  PERFORM set_config('app.current_org', coalesce(previous, ''), true);

  RAISE NOTICE '0050: cleared % colliding and % malformed kiosk badges in % organizations',
    total_duplicates, total_invalid, total_orgs;
END $$;

-- 3. Enforce uniqueness and format from now on.
CREATE UNIQUE INDEX IF NOT EXISTS "employees_org_badge_uidx"
  ON "employees" ("organization_id", "badge_id")
  WHERE "badge_id" IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'employees_badge_format_chk'
      AND conrelid = 'public.employees'::regclass
  ) THEN
    ALTER TABLE public.employees
      ADD CONSTRAINT employees_badge_format_chk CHECK (
        badge_id IS NULL OR (
          badge_id ~ '^[A-Za-z0-9._:-]{3,64}$'
          AND badge_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ) NOT VALID;
  END IF;
END $$;

ALTER TABLE "employees" VALIDATE CONSTRAINT "employees_badge_format_chk";

-- 4. The unique index serves the kiosk lookup.
DROP INDEX IF EXISTS "employees_badge_idx";
