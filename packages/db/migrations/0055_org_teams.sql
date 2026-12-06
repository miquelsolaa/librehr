-- ORG-003 (#201): retain legacy teams as groups with dated memberships.
-- The old table has no membership rows to copy. Its department and lead FKs
-- were keyed by id alone; the destination checks both references by tenant.
-- The migration runner wraps these changes in one transaction. Keep legacy
-- writers out until the copy is verified and the table can be retired.
LOCK TABLE public.teams IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.org_groups
  DROP CONSTRAINT org_groups_kind_check,
  ADD COLUMN department_id uuid,
  ADD CONSTRAINT org_groups_kind_check CHECK (kind IN ('project', 'area', 'team')),
  ADD CONSTRAINT org_groups_team_department_check
    CHECK (kind = 'team' OR department_id IS NULL),
  ADD CONSTRAINT org_groups_team_department_fk
    FOREIGN KEY (organization_id, department_id)
    REFERENCES public.departments (organization_id, id)
    ON DELETE SET NULL (department_id);

CREATE INDEX org_groups_department_idx
  ON public.org_groups (organization_id, department_id)
  WHERE department_id IS NOT NULL;

DO $$
DECLARE
  org_id uuid;
  previous_org text := current_setting('app.current_org', true);
BEGIN
  -- The owner remains subject to FORCE RLS throughout the backfill.
  FOR org_id IN SELECT id FROM public.organizations ORDER BY id LOOP
    PERFORM set_config('app.current_org', org_id::text, true);

    -- Destination constraints abort on ID/name conflicts, invalid values
    -- and cross-tenant department or lead references.
    INSERT INTO public.org_groups
      (id, organization_id, kind, name, department_id, lead_employee_id, created_at, updated_at)
    SELECT id, organization_id, 'team', name, department_id, lead_employee_id, created_at, updated_at
    FROM public.teams WHERE organization_id = org_id;

    IF EXISTS (
      SELECT id, organization_id, name, department_id, lead_employee_id, created_at, updated_at
      FROM public.teams WHERE organization_id = org_id
      EXCEPT
      SELECT id, organization_id, name, department_id, lead_employee_id, created_at, updated_at
      FROM public.org_groups WHERE organization_id = org_id AND kind = 'team'
    ) THEN
      RAISE EXCEPTION 'Legacy team verification failed; team retirement rolled back';
    END IF;
  END LOOP;
  PERFORM set_config('app.current_org', coalesce(previous_org, ''), true);
END $$;

DROP TABLE public.teams;

COMMENT ON TABLE public.org_groups IS
  'ORG-003/007: teams, projects and areas with dated employee memberships. Archived, never deleted by the API.';
