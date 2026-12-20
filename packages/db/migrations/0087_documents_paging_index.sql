-- 0087_documents_paging_index.sql
-- DOC-001: GET /v1/documents reads one page of an organization's live
-- documents, newest first (DocumentRepository.list: organization_id = ...,
-- deleted_at IS NULL, ORDER BY created_at DESC, id DESC, LIMIT/OFFSET).
-- Until now only (organization_id) WHERE deleted_at IS NULL served it, so
-- every page sorted all of the organization's live documents. This index
-- returns them in page order.
--
-- documents_live_org_idx (0024) is the leading column of the new index with
-- the same predicate, so it is dropped. documents_org_idx stays: it serves
-- the data-subject export, which also lists soft-deleted documents.
--
-- The migration runner applies each file inside one transaction, so
-- CONCURRENTLY is not available (see 0027). A plain CREATE INDEX holds a
-- SHARE lock on documents for the build: reads continue, uploads wait until
-- it finishes. Safe on a populated database.
-- Rollback: CREATE INDEX documents_live_org_idx ON documents (organization_id)
-- WHERE deleted_at IS NULL; DROP INDEX documents_live_org_created_id_idx;

CREATE INDEX IF NOT EXISTS "documents_live_org_created_id_idx"
  ON "documents" ("organization_id", "created_at" DESC, "id" DESC)
  WHERE "deleted_at" IS NULL;

DROP INDEX IF EXISTS "documents_live_org_idx";
