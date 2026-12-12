-- 0076_kiosk_role_access_expiry.sql
-- TIM-010, ADR 0005: the built-in `kiosk` device role.
--
-- `memberships.role` and `invitations.role` are free text, so the role needs
-- no schema change to exist. This migration adds the invariant the ADR asks
-- for: a kiosk membership (and a kiosk invitation) always carries an access
-- end date, like an auditor's (0029), so a shared device's account lapses
-- unless an administrator renews it. librehr_auth_membership (0029) already
-- skips a membership whose access_expires_at has passed, whatever its role.
--
-- Additive and safe on a populated database. No install has kiosk rows
-- through the API (the role did not exist), but a row written by hand would
-- make the constraint fail, so such rows first get the same 90-day end date
-- 0029 gave to auditors. Nothing is deleted.

-- 1. Backfill. Both tables are under FORCE ROW LEVEL SECURITY, which also
-- binds the owner running this migration; it is lifted for the two updates
-- only, as in 0029.
ALTER TABLE "memberships" NO FORCE ROW LEVEL SECURITY;
UPDATE "memberships"
SET "access_expires_at" = now() + interval '90 days'
WHERE "role" = 'kiosk' AND "access_expires_at" IS NULL;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;

ALTER TABLE "invitations" NO FORCE ROW LEVEL SECURITY;
UPDATE "invitations"
SET "access_expires_at" = now() + interval '90 days'
WHERE "role" = 'kiosk' AND "access_expires_at" IS NULL;
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;

-- 2. The invariant. Dropped first so the file can be re-applied by tests.
ALTER TABLE "memberships"
  DROP CONSTRAINT IF EXISTS "memberships_kiosk_access_expiry_check";
ALTER TABLE "memberships"
  ADD CONSTRAINT "memberships_kiosk_access_expiry_check"
  CHECK ("role" <> 'kiosk' OR "access_expires_at" IS NOT NULL);
ALTER TABLE "invitations"
  DROP CONSTRAINT IF EXISTS "invitations_kiosk_access_expiry_check";
ALTER TABLE "invitations"
  ADD CONSTRAINT "invitations_kiosk_access_expiry_check"
  CHECK ("role" <> 'kiosk' OR "access_expires_at" IS NOT NULL);
