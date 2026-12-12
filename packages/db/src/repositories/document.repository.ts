import type { TenantTx } from "../with-tenant.js";

export interface DocumentRow {
  id: string;
  organizationId: string;
  employeeId: string | null;
  employeeName?: string | null | undefined;
  title: string;
  category: string;
  description: string | null;
  audienceType: string;
  targetDepartmentId: string | null;
  targetLocationId: string | null;
  createdById: string;
  latestVersionNumber: number;
  latestFilename: string;
  latestMimeType: string;
  latestSizeBytes: number;
  latestStorageKey: string;
  createdAt: Date;
  updatedAt: Date;
  /** DOC-001 soft delete; only ever set in data-subject exports. */
  deletedAt: Date | null;
}

export interface DocumentVersionRow {
  id: string;
  organizationId: string;
  documentId: string;
  versionNumber: number;
  storageKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  uploadedById: string;
  createdAt: Date;
}

export interface DocumentTemplateRow {
  id: string;
  organizationId: string;
  name: string;
  category: string;
  description: string | null;
  content: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Which documents a caller may see in a listing (DOC-003), as data the query
 * can apply. Built by the API's document policy; "all" means no restriction
 * of that kind. A document is matched by exactly one rule: payslips first,
 * then company-wide documents (no employee), then personal ones.
 */
export interface DocumentVisibility {
  /** Employees whose payslips are visible. */
  payslipsOf: "all" | readonly string[];
  /** Employees whose personal (non-payslip) documents are visible. */
  personalOf: "all" | readonly string[];
  /** Company-wide documents: all, or those addressed to these audiences. */
  companyWide:
    "all" | { departmentIds: readonly string[]; locationId: string | null };
}

export class DocumentRepository {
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
        AND (${filters.includeDeleted ?? false} = true OR d.deleted_at IS NULL)
        AND (${filters.employeeId ?? null}::uuid IS NULL OR d.employee_id = ${filters.employeeId ?? null})
        AND (${filters.category ?? null}::text IS NULL OR d.category = ${filters.category ?? null})
        AND (
          ${filters.isCompanyWide ?? null}::boolean IS NULL
          OR (${filters.isCompanyWide ?? false} = true AND d.employee_id IS NULL)
          OR (${filters.isCompanyWide ?? false} = false AND d.employee_id IS NOT NULL)
        )
        ${visible}
      ORDER BY d.created_at DESC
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

  // DOC-007: Document Templates
  async createTemplate(
    tx: TenantTx,
    data: {
      name: string;
      category: string;
      description?: string | null | undefined;
      content: string;
      createdById: string;
    },
  ): Promise<DocumentTemplateRow> {
    const rows = await tx<DocumentTemplateRow[]>`
      INSERT INTO document_templates (
        name, category, description, content, created_by_id
      ) VALUES (
        ${data.name},
        ${data.category},
        ${data.description ?? null},
        ${data.content},
        ${data.createdById}
      )
      RETURNING
        id,
        organization_id as "organizationId",
        name,
        category,
        description,
        content,
        created_by_id as "createdById",
        created_at as "createdAt",
        updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async listTemplates(
    tx: TenantTx,
    category?: string | undefined,
  ): Promise<DocumentTemplateRow[]> {
    return tx<DocumentTemplateRow[]>`
      SELECT
        id,
        organization_id as "organizationId",
        name,
        category,
        description,
        content,
        created_by_id as "createdById",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM document_templates
      WHERE 1=1
      ${category ? tx`AND category = ${category}` : tx``}
      ORDER BY name ASC
    `;
  }

  async getTemplateById(
    tx: TenantTx,
    id: string,
  ): Promise<DocumentTemplateRow | null> {
    const rows = await tx<DocumentTemplateRow[]>`
      SELECT
        id,
        organization_id as "organizationId",
        name,
        category,
        description,
        content,
        created_by_id as "createdById",
        created_at as "createdAt",
        updated_at as "updatedAt"
      FROM document_templates
      WHERE id = ${id}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  async deleteTemplate(tx: TenantTx, id: string): Promise<boolean> {
    const res = await tx`DELETE FROM document_templates WHERE id = ${id}`;
    return res.count > 0;
  }
}
