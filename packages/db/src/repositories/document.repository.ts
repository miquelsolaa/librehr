import type { TenantTx } from "../with-tenant.js";
import { DocumentTemplateRepository } from "./document-template.repository.js";
import type { DocumentRow, DocumentVisibility } from "./document-types.js";

export type {
  DocumentRow,
  DocumentTemplateRow,
  DocumentVersionRow,
  DocumentVisibility,
} from "./document-types.js";

export class DocumentRepository extends DocumentTemplateRepository {
  async createDocument(
    tx: TenantTx,
    data: {
      employeeId?: string | null | undefined;
      title: string;
      category: string;
      description?: string | null | undefined;
      audienceType?: string | undefined;
      targetDepartmentId?: string | null | undefined;
      targetLocationId?: string | null | undefined;
      createdById: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      sha256Hash: string;
      storageKey: string;
      /** Client Idempotency-Key (migration 0070); the same key by the same uploader is refused. */
      idempotencyKey?: string | null | undefined;
    },
  ): Promise<DocumentRow> {
    const docRows = await tx<{ id: string }[]>`
      INSERT INTO documents (
        employee_id, title, category, description,
        audience_type, target_department_id, target_location_id,
        created_by_id, idempotency_key
      ) VALUES (
        ${data.employeeId ?? null},
        ${data.title},
        ${data.category},
        ${data.description ?? null},
        ${data.audienceType ?? "individual"},
        ${data.targetDepartmentId ?? null},
        ${data.targetLocationId ?? null},
        ${data.createdById},
        ${data.idempotencyKey ?? null}
      )
      RETURNING id
    `;

    const docId = docRows[0]!.id;

    await tx`
      INSERT INTO document_versions (
        document_id, version_number, storage_key,
        filename, mime_type, size_bytes, sha256_hash,
        uploaded_by_id
      ) VALUES (
        ${docId},
        1,
        ${data.storageKey},
        ${data.filename},
        ${data.mimeType},
        ${data.sizeBytes},
        ${data.sha256Hash},
        ${data.createdById}
      )
    `;

    const doc = await this.findById(tx, docId);
    return doc!;
  }

  /** The document an uploader's Idempotency-Key created, if any (replays). */
  async findByIdempotencyKey(
    tx: TenantTx,
    createdById: string,
    key: string,
  ): Promise<DocumentRow | null> {
    const rows = await tx<{ id: string }[]>`
      SELECT id FROM documents
      WHERE created_by_id = ${createdById} AND idempotency_key = ${key}
      LIMIT 1
    `;
    return rows[0] ? this.findById(tx, rows[0].id) : null;
  }

  async findById(tx: TenantTx, id: string): Promise<DocumentRow | null> {
    const rows = await tx<DocumentRow[]>`
      SELECT d.id, d.organization_id as "organizationId", d.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             d.title, d.category, d.description, d.audience_type as "audienceType",
             d.target_department_id as "targetDepartmentId", d.target_location_id as "targetLocationId",
             d.created_by_id as "createdById",
             v.version_number as "latestVersionNumber",
             v.filename as "latestFilename",
             v.mime_type as "latestMimeType",
             v.size_bytes as "latestSizeBytes",
             v.storage_key as "latestStorageKey",
             d.created_at as "createdAt", d.updated_at as "updatedAt",
             d.deleted_at as "deletedAt"
      FROM documents d
      LEFT JOIN employees e ON e.id = d.employee_id
      JOIN LATERAL (
        SELECT version_number, filename, mime_type, size_bytes, storage_key
        FROM document_versions
        WHERE document_id = d.id
        ORDER BY version_number DESC
        LIMIT 1
      ) v ON true
      WHERE d.id = ${id} AND d.organization_id = ${tx.__tenantContext.organizationId}
        AND d.deleted_at IS NULL
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async list(
    tx: TenantTx,
    filters: {
      employeeId?: string | undefined;
      category?: string | undefined;
      isCompanyWide?: boolean | undefined;
      /** Data-subject exports (ADM-004) include soft-deleted documents still held. */
      includeDeleted?: boolean | undefined;
      /** DOC-003: restricts the rows to what the caller may list. */
      visibility?: "all" | DocumentVisibility | undefined;
      /** One page, newest first; omitted returns every row (DSR export). */
      page?: { limit: number; offset: number } | undefined;
    } = {},
  ): Promise<DocumentRow[]> {
    const v = filters.visibility === "all" ? undefined : filters.visibility;
    const ids = (list: "all" | readonly string[]) =>
      list === "all" ? [] : [...list];
    const audiences = v && v.companyWide !== "all" ? v.companyWide : null;
    const visible = v
      ? tx`AND CASE
          WHEN d.category = 'payslips' THEN
            ${v.payslipsOf === "all"} OR d.employee_id = ANY(${ids(v.payslipsOf)}::uuid[])
          WHEN d.employee_id IS NULL THEN
            ${v.companyWide === "all"}
            OR d.audience_type = 'company'
            OR (d.audience_type = 'department'
                AND d.target_department_id = ANY(${[...(audiences?.departmentIds ?? [])]}::uuid[]))
            OR (d.audience_type = 'location'
                AND d.target_location_id = ${audiences?.locationId ?? null}::uuid)
          ELSE
            ${v.personalOf === "all"} OR d.employee_id = ANY(${ids(v.personalOf)}::uuid[])
        END`
      : tx``;
    // Optional filters are left out of the statement rather than switched
    // off with a bound flag: a cached generic plan then still sees
    // `deleted_at IS NULL` and the page order, and pages through
    // documents_live_org_created_id_idx (migration 0087) without a sort.
    const companyWide =
      filters.isCompanyWide === undefined
        ? tx``
        : filters.isCompanyWide
          ? tx`AND d.employee_id IS NULL`
          : tx`AND d.employee_id IS NOT NULL`;
    return tx<DocumentRow[]>`
      SELECT d.id, d.organization_id as "organizationId", d.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             d.title, d.category, d.description, d.audience_type as "audienceType",
             d.target_department_id as "targetDepartmentId", d.target_location_id as "targetLocationId",
             d.created_by_id as "createdById",
             v.version_number as "latestVersionNumber",
             v.filename as "latestFilename",
             v.mime_type as "latestMimeType",
             v.size_bytes as "latestSizeBytes",
             v.storage_key as "latestStorageKey",
             d.created_at as "createdAt", d.updated_at as "updatedAt",
             d.deleted_at as "deletedAt"
      FROM documents d
      LEFT JOIN employees e ON e.id = d.employee_id
      JOIN LATERAL (
        SELECT version_number, filename, mime_type, size_bytes, storage_key
        FROM document_versions
        WHERE document_id = d.id
        ORDER BY version_number DESC
        LIMIT 1
      ) v ON true
      WHERE d.organization_id = ${tx.__tenantContext.organizationId}
        ${filters.includeDeleted ? tx`` : tx`AND d.deleted_at IS NULL`}
        ${filters.employeeId ? tx`AND d.employee_id = ${filters.employeeId}` : tx``}
        ${filters.category ? tx`AND d.category = ${filters.category}` : tx``}
        ${companyWide}
        ${visible}
      -- id breaks ties: a bulk upload creates many rows with one created_at,
      -- and pages must neither repeat nor skip them.
      ORDER BY d.created_at DESC, d.id DESC
      ${filters.page ? tx`LIMIT ${filters.page.limit} OFFSET ${filters.page.offset}` : tx``}
    `;
  }

  /**
   * DOC-001 soft delete: hides the document from every read path while its
   * row, versions and stored files are kept for retention enforcement
   * (ADM-005). Returns false when the id is unknown or already deleted.
   */
  async softDelete(tx: TenantTx, id: string): Promise<boolean> {
    const res = await tx`
      UPDATE documents SET deleted_at = now(), updated_at = now()
      WHERE id = ${id}
        AND organization_id = ${tx.__tenantContext.organizationId}
        AND deleted_at IS NULL
    `;
    return res.count > 0;
  }

  async acknowledge(
    tx: TenantTx,
    documentId: string,
    employeeId: string,
  ): Promise<{ id: string; acknowledgedAt: Date }> {
    const rows = await tx<{ id: string; acknowledgedAt: Date }[]>`
      INSERT INTO document_acknowledgements (document_id, employee_id)
      VALUES (${documentId}, ${employeeId})
      RETURNING id, acknowledged_at as "acknowledgedAt"
    `;
    return rows[0]!;
  }

  async getAcknowledgements(
    tx: TenantTx,
    documentId: string,
  ): Promise<
    {
      id: string;
      employeeId: string;
      employeeName: string;
      acknowledgedAt: Date;
    }[]
  > {
    return tx<
      {
        id: string;
        employeeId: string;
        employeeName: string;
        acknowledgedAt: Date;
      }[]
    >`
      SELECT da.id, da.employee_id as "employeeId",
             CONCAT(e.first_name, ' ', e.last_name) as "employeeName",
             da.acknowledged_at as "acknowledgedAt"
      FROM document_acknowledgements da
      JOIN employees e ON e.id = da.employee_id
      WHERE da.document_id = ${documentId}
      ORDER BY da.acknowledged_at DESC
    `;
  }
}
