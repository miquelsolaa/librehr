import type { TenantTx } from "../with-tenant.js";
import type { DocumentVersionRow } from "./document.repository.js";

/** A version without its storage key, safe to return to clients. */
export type DocumentVersionSummary = Omit<
  DocumentVersionRow,
  "organizationId" | "storageKey" | "sha256Hash"
>;

/**
 * DOC-001 "replace (versioned)": a replacement adds a version; earlier
 * versions and their files are kept (append-only), and the newest version is
 * what list and download return.
 */
export class DocumentVersionRepository {
  /**
   * Locks a live document of the current tenant and returns the next version
   * number, or null when the id is unknown, foreign or soft-deleted. The row
   * lock serialises concurrent replacements, so two never get one number.
   */
  async lockNextVersionNumber(
    tx: TenantTx,
    documentId: string,
  ): Promise<number | null> {
    const docs = await tx<{ id: string }[]>`
      SELECT id FROM documents
      WHERE id = ${documentId}
        AND organization_id = ${tx.__tenantContext.organizationId}
        AND deleted_at IS NULL
      FOR UPDATE
    `;
    if (docs.length === 0) return null;
    const [row] = await tx<{ next: number }[]>`
      SELECT COALESCE(MAX(version_number), 0)::int + 1 AS next
      FROM document_versions
      WHERE document_id = ${documentId}
    `;
    return row?.next ?? 1;
  }

  /** Appends a version (call lockNextVersionNumber first) and touches the document. */
  async addVersion(
    tx: TenantTx,
    data: {
      documentId: string;
      versionNumber: number;
      storageKey: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sha256Hash: string;
      uploadedById: string;
    },
  ): Promise<void> {
    await tx`
      INSERT INTO document_versions (
        document_id, version_number, storage_key,
        filename, mime_type, size_bytes, sha256_hash, uploaded_by_id
      ) VALUES (
        ${data.documentId}, ${data.versionNumber}, ${data.storageKey},
        ${data.filename}, ${data.mimeType}, ${data.sizeBytes},
        ${data.sha256Hash}, ${data.uploadedById}
      )
    `;
    await tx`
      UPDATE documents SET updated_at = now()
      WHERE id = ${data.documentId}
        AND organization_id = ${tx.__tenantContext.organizationId}
    `;
  }

  /** Checks the committed reference before cleaning up a staged object. */
  async hasStorageKey(
    tx: TenantTx,
    documentId: string,
    storageKey: string,
  ): Promise<boolean> {
    // Wait for the upload transaction to finish before checking whether
    // an interrupted connection hid a successful commit.
    await tx`
      SELECT id FROM documents
      WHERE organization_id = ${tx.__tenantContext.organizationId}
        AND id = ${documentId}
      FOR UPDATE
    `;
    const [row] = await tx<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM document_versions
        WHERE organization_id = ${tx.__tenantContext.organizationId}
          AND document_id = ${documentId}
          AND storage_key = ${storageKey}
      ) AS found
    `;
    return row?.found ?? false;
  }

  /** Every version of a document, newest first, without storage keys. */
  async listVersions(
    tx: TenantTx,
    documentId: string,
  ): Promise<DocumentVersionSummary[]> {
    return tx<DocumentVersionSummary[]>`
      SELECT id, document_id AS "documentId", version_number AS "versionNumber",
             filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
             uploaded_by_id AS "uploadedById", created_at AS "createdAt"
      FROM document_versions
      WHERE document_id = ${documentId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY version_number DESC
    `;
  }

  /** One version of a document, with its storage key, or null. */
  async findVersion(
    tx: TenantTx,
    documentId: string,
    versionNumber: number,
  ): Promise<DocumentVersionRow | null> {
    const rows = await tx<DocumentVersionRow[]>`
      SELECT id, organization_id AS "organizationId", document_id AS "documentId",
             version_number AS "versionNumber", storage_key AS "storageKey",
             filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
             sha256_hash AS "sha256Hash", uploaded_by_id AS "uploadedById",
             created_at AS "createdAt"
      FROM document_versions
      WHERE document_id = ${documentId}
        AND version_number = ${versionNumber}
        AND organization_id = ${tx.__tenantContext.organizationId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }
}
