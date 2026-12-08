-- Idempotent document uploads (NOT-001, council decision D-19 follow-up).
--
-- A client may send an Idempotency-Key with an upload. Retrying the same key
-- by the same uploader returns the document that key created, instead of a
-- second copy, a second audit entry and a second notice. Requests without a
-- key behave as before. Additive and safe on a populated database: existing
-- rows keep NULL, and the unique index covers only keyed rows.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS documents_idempotency_key_uq
  ON documents (organization_id, created_by_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
