import type { TenantTx } from "../with-tenant.js";

/**
 * Database side of the operator rewrap of stored document files (audit
 * finding 37): the files themselves live in object storage, which only the
 * API reaches, so this repository lists the versions to look at and moves a
 * version to the re-encrypted copy. Run as the schema owner inside
 * `withTenant`, so FORCE RLS keeps every statement to one organization.
 */
export interface DocumentFileForRewrap {
  id: string;
  storageKey: string;
  /** SHA-256 (hex) of the plain file, checked before the copy is used. */
  sha256Hash: string;
}

export class DocumentFileRewrapRepository {
  /** One keyset-ordered batch of the organization's document versions. */
  async listBatch(
    tx: TenantTx,
    afterId: string,
    limit: number,
  ): Promise<DocumentFileForRewrap[]> {
    return tx<DocumentFileForRewrap[]>`
      SELECT id, storage_key AS "storageKey", sha256_hash AS "sha256Hash"
      FROM document_versions
      WHERE id > ${afterId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY id
      LIMIT ${limit}
    `;
  }

  /**
   * Points a version at its re-encrypted copy. Applies only while the row
   * still names the file that was read, so a concurrent change wins; returns
   * whether the row was moved.
   */
  async moveToStorageKey(
    tx: TenantTx,
    versionId: string,
    fromKey: string,
    toKey: string,
  ): Promise<boolean> {
    const result = await tx`
      UPDATE document_versions SET storage_key = ${toKey}
      WHERE id = ${versionId}
        AND storage_key = ${fromKey}
        AND organization_id = ${tx.__tenantContext.organizationId}
    `;
    return result.count === 1;
  }
}
