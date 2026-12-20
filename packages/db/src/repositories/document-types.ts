// Row and filter shapes of the document tables, split from document.repository.ts.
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
