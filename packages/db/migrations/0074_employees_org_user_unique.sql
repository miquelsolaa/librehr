-- 0074_employees_org_user_unique.sql
-- AUTH-005: a user account is linked to at most one employee record per
-- organization.
--
-- Until now accepting a second invitation to the same organization (a role
-- change, a re-invite) inserted another employees row for the same user, and
-- employees_org_user_idx (0021) was a plain index. Lookups by user then
-- picked one of the rows in no defined order. The API now reuses the
-- existing record (apps/api/src/routes/invitations.ts); this migration makes
-- the database enforce it:
--
-- 1. For every (organization, user) linked to more than one employee record
--    it keeps ONE record linked and sets user_id = NULL on the others. No
--    row is deleted and no other column changes: the unlinked records stay
--    in the directory for an admin to review, merge by hand or terminate.
--    The record that stays linked is chosen deterministically:
--      a. a terminated record before any other. The sign-in lookups (0021)
--         already deny access when any linked record is terminated and its
--         date has arrived, so keeping that one linked means the migration
--         never gives access back to someone it was withdrawn from;
--      b. then the record most rows of other tables refer to (time events,
--         leave, employment periods, documents, ...: every foreign key that
--         points at employees.id is counted), that is, the one in use;
--      c. then the oldest (created_at, then id).
-- 2. Writes one audit_log row per unlinked record (action
--    employee.user_unlinked_by_migration, no actor, the unlinked employee as
--    the resource, metadata with the kept employee id: ids only) and RAISEs
--    a NOTICE with totals.
-- 3. Adds the unique index employees_org_user_uidx on
--    (organization_id, user_id) WHERE user_id IS NOT NULL.
-- 4. Drops employees_org_user_idx, which the unique index replaces for the
--    sign-in lookups (user_id = x implies user_id IS NOT NULL).
--
-- RLS is forced on employees for the owner too, so the cleanup runs under
-- each organization's own app.current_org, restored afterwards (pattern of
-- 0025 and 0050). Writes to employees are blocked for the rest of the
-- migration transaction (SHARE ROW EXCLUSIVE; reads continue) so that no
-- duplicate can appear between the cleanup and the index build.
--
-- Safe to re-run: a second run finds no duplicates and the index exists.
-- Installs without duplicates only get the index.
--
-- Rollback: DROP INDEX employees_org_user_uidx; CREATE INDEX
-- employees_org_user_idx ON employees (organization_id, user_id). To link an
-- unlinked record again, take its user from the audit entry's kept employee
-- (after unlinking that one) or from the pre-upgrade backup.

LOCK TABLE public.employees IN SHARE ROW EXCLUSIVE MODE;

-- 1 and 2. Clean up per organization.
DO $$
DECLARE
  org record;
  grp record;
  cand record;
  fk record;
  previous text := current_setting('app.current_org', true);
  v_refs bigint;
  v_n bigint;
  v_keep uuid;
  v_keep_terminated boolean;
  v_keep_refs bigint;
  v_better boolean;
  total_users integer := 0;
  total_unlinked integer := 0;
  total_orgs integer := 0;
  org_unlinked integer;
BEGIN
  FOR org IN SELECT id FROM public.organizations ORDER BY id LOOP
    PERFORM set_config('app.current_org', org.id::text, true);
    org_unlinked := 0;

    FOR grp IN
      SELECT e.user_id
      FROM public.employees e
      WHERE e.organization_id = org.id AND e.user_id IS NOT NULL
      GROUP BY e.user_id
      HAVING count(*) > 1
      ORDER BY e.user_id
    LOOP
      v_keep := NULL;

      FOR cand IN
        SELECT e.id, e.status = 'terminated' AS terminated, e.created_at
        FROM public.employees e
        WHERE e.organization_id = org.id AND e.user_id = grp.user_id
        ORDER BY e.created_at, e.id
      LOOP
        -- Rows of other tables that point at this record.
        v_refs := 0;
        FOR fk IN
          SELECT DISTINCT c.conrelid::regclass AS tbl, a.attname AS col
          FROM pg_catalog.pg_constraint c
          CROSS JOIN LATERAL unnest(c.conkey, c.confkey) AS k(con, conf)
          JOIN pg_catalog.pg_attribute fa
            ON fa.attrelid = c.confrelid AND fa.attnum = k.conf
           AND fa.attname = 'id'
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = c.conrelid AND a.attnum = k.con
          WHERE c.contype = 'f'
            AND c.confrelid = 'public.employees'::regclass
          ORDER BY 1, 2
        LOOP
          EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', fk.tbl, fk.col)
            INTO v_n USING cand.id;
          v_refs := v_refs + v_n;
        END LOOP;

        -- Candidates arrive oldest first, so only a strictly better one
        -- replaces the current choice (rule c is the arrival order).
        v_better := v_keep IS NULL
          OR (cand.terminated AND NOT v_keep_terminated)
          OR (cand.terminated = v_keep_terminated AND v_refs > v_keep_refs);
        IF v_better THEN
          v_keep := cand.id;
          v_keep_terminated := cand.terminated;
          v_keep_refs := v_refs;
        END IF;
      END LOOP;

      WITH unlinked AS (
        UPDATE public.employees e
        SET user_id = NULL,
            updated_at = now()
        WHERE e.organization_id = org.id
          AND e.user_id = grp.user_id
          AND e.id <> v_keep
        RETURNING e.id
      ),
      logged AS (
        INSERT INTO public.audit_log (
          organization_id, actor_id, action, resource_type, resource_id, metadata
        )
        SELECT org.id,
               NULL,
               'employee.user_unlinked_by_migration',
               'employee',
               u.id::text,
               jsonb_build_object('migration', '0074', 'keptEmployeeId', v_keep)
        FROM unlinked u
        RETURNING 1
      )
      SELECT count(*) INTO v_n FROM logged;

      org_unlinked := org_unlinked + v_n;
      total_users := total_users + 1;
    END LOOP;

    IF org_unlinked > 0 THEN
      total_unlinked := total_unlinked + org_unlinked;
      total_orgs := total_orgs + 1;
    END IF;
  END LOOP;

  PERFORM set_config('app.current_org', coalesce(previous, ''), true);

  RAISE NOTICE '0074: unlinked % duplicate employee records of % users in % organizations',
    total_unlinked, total_users, total_orgs;
END $$;

-- 3. One linked employee record per organization and user from now on.
CREATE UNIQUE INDEX IF NOT EXISTS "employees_org_user_uidx"
  ON "employees" ("organization_id", "user_id")
  WHERE "user_id" IS NOT NULL;

-- 4. The unique index serves the sign-in lookups.
DROP INDEX IF EXISTS "employees_org_user_idx";
