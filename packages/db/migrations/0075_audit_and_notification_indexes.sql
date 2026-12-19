-- 0075_audit_and_notification_indexes.sql
-- ADM-002 / NOT-002: indexes for the queries the application really runs.
--
-- audit_log is read per organization, newest first, with keyset pagination on
-- (created_at, id), and filtered by resource_type / resource_id. Until now it
-- only had single-column indexes on organization_id and created_at, and one
-- on (entity_type, entity_id), columns the repository no longer filters on.
--
-- notifications are read per user, newest first (the bell and the
-- data-subject export).
--
-- The migration runner applies each file inside one transaction, so
-- CONCURRENTLY is not available (see 0027). A plain CREATE INDEX holds a
-- SHARE lock on the table for the build: reads continue, writes to audit_log
-- and notifications wait until it finishes. On a large audit_log apply this
-- upgrade in a quiet period.
--
-- Additive and forward-only: no existing index is dropped. Rollback:
-- DROP INDEX audit_log_org_created_id_idx, audit_log_org_resource_idx,
-- notifications_user_created_idx;

CREATE INDEX IF NOT EXISTS "audit_log_org_created_id_idx"
  ON "audit_log" ("organization_id", "created_at" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "audit_log_org_resource_idx"
  ON "audit_log" ("organization_id", "resource_type", "resource_id");

CREATE INDEX IF NOT EXISTS "notifications_user_created_idx"
  ON "notifications" ("user_id", "created_at");
