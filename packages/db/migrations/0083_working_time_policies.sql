-- 0083_working_time_policies.sql
-- TIM-005: per-organization working-time policy for the roster and
-- timesheet warnings (minimum daily rest, maximum daily and weekly hours,
-- and how the weekly maximum is averaged).
--
-- At most one row per organization. No rows are seeded: a missing row means
-- the Spanish statutory defaults of packages/core (STATUTORY_WORKING_TIME_
-- POLICY: 12 h rest, ET art. 34.3; 9 h a day, ET art. 34.3; 40 h a week per
-- ISO week), so a default can change later without a data migration. The
-- column defaults below match them for rows inserted with only some values.
--
-- The bounds mirror WORKING_TIME_POLICY_BOUNDS in packages/contracts. The
-- daily maximum may not exceed the weekly one.
--
-- The policy only drives warnings: it never blocks a roster change or a
-- clock event (COMPLIANCE.md, ET arts. 34-37).
--
-- New table only (additive), safe on a populated database.
-- Rollback: DROP TABLE working_time_policies; no existing data changes.

CREATE TABLE IF NOT EXISTS "working_time_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL
    DEFAULT NULLIF(current_setting('app.current_org', true), '')::uuid
    REFERENCES "organizations"("id") ON DELETE CASCADE,
  "minimum_daily_rest_hours" numeric(4, 2) NOT NULL DEFAULT 12,
  "maximum_daily_hours" numeric(4, 2) NOT NULL DEFAULT 9,
  "maximum_weekly_hours" numeric(4, 2) NOT NULL DEFAULT 40,
  "weekly_hours_averaging" text NOT NULL DEFAULT 'iso_week',
  "updated_by" uuid NULL REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "working_time_policies_org_unique" UNIQUE ("organization_id"),
  CONSTRAINT "working_time_policies_rest_check"
    CHECK ("minimum_daily_rest_hours" BETWEEN 1 AND 24),
  CONSTRAINT "working_time_policies_daily_check"
    CHECK ("maximum_daily_hours" BETWEEN 1 AND 24),
  CONSTRAINT "working_time_policies_weekly_check"
    CHECK ("maximum_weekly_hours" BETWEEN 1 AND 80),
  CONSTRAINT "working_time_policies_daily_within_weekly"
    CHECK ("maximum_daily_hours" <= "maximum_weekly_hours"),
  CONSTRAINT "working_time_policies_averaging_check"
    CHECK ("weekly_hours_averaging" IN ('iso_week', 'annual'))
);

ALTER TABLE "working_time_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "working_time_policies" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "working_time_policies_tenant_isolation" ON "working_time_policies";
CREATE POLICY "working_time_policies_tenant_isolation" ON "working_time_policies"
  FOR ALL
  USING (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid)
  WITH CHECK (organization_id = NULLIF(current_setting('app.current_org', true), '')::uuid);

-- The API reads the policy for every roster change and admins upsert it.
-- No DELETE: resetting stores the defaults, so the change stays audited.
-- Explicit, in case the default privileges of 0015 belong to another role.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'librehr_app') THEN
    GRANT SELECT, INSERT, UPDATE ON "working_time_policies" TO librehr_app;
    REVOKE DELETE, TRUNCATE ON "working_time_policies" FROM librehr_app;
  END IF;
END $$;

COMMENT ON TABLE "working_time_policies" IS
  'TIM-005: per-organization working-time limits for warnings; a missing row means the statutory defaults.';
