import { z } from "zod";
import { optionalFilter } from "./common.js";

export const DocumentCategorySchema = z.enum([
  "contracts",
  "payslips",
  "certificates",
  "company_policies",
  "other",
]);
export type DocumentCategory = z.infer<typeof DocumentCategorySchema>;

/** Most documents one `GET /documents` call returns. */
export const DOCUMENTS_MAX_PAGE_SIZE = 100;

export const ListDocumentsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  category: optionalFilter(DocumentCategorySchema),
  isCompanyWide: optionalFilter(
    z.enum(["true", "false"]).transform((v) => v === "true"),
  ),
  /** 1-based page, newest first. Defaults to the first. */
  page: optionalFilter(z.coerce.number().int().min(1)),
  /** Documents per page, at most and by default 100. */
  pageSize: optionalFilter(
    z.coerce.number().int().min(1).max(DOCUMENTS_MAX_PAGE_SIZE),
  ),
});
export type ListDocumentsQuery = z.infer<typeof ListDocumentsQuerySchema>;

export const ListDocumentTemplatesQuerySchema = z.object({
  category: optionalFilter(z.string().max(100)),
});
export type ListDocumentTemplatesQuery = z.infer<
  typeof ListDocumentTemplatesQuerySchema
>;

export const DocumentItemSchema = z.object({
  id: z.guid(),
  employeeId: z.guid().nullable(),
  employeeName: z.string().nullable().optional(),
  title: z.string(),
  category: DocumentCategorySchema,
  description: z.string().nullable().optional(),
  audienceType: z.enum(["individual", "company", "department", "location"]),
  targetDepartmentId: z.guid().nullable().optional(),
  targetLocationId: z.guid().nullable().optional(),
  createdById: z.guid(),
  latestVersionNumber: z.number().int(),
  latestFilename: z.string(),
  latestMimeType: z.string(),
  latestSizeBytes: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentItem = z.infer<typeof DocumentItemSchema>;

/**
 * Upload limits shared with the web client for pre-checks. They mirror
 * MAX_FILE_SIZE_BYTES and ALLOWED_MIME_TYPES in @librehr/core (contracts may
 * not import core); an API test keeps the two in step.
 */
export const DOCUMENT_MAX_FILE_BYTES = 15 * 1024 * 1024;
export const DOCUMENT_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;
/** DOC-005: files per bulk payslip request; the web client batches. */
export const BULK_PAYSLIP_MAX_FILES = 100;

export const CreateDocumentRequestSchema = z.object({
  employeeId: z.guid().optional(),
  title: z.string().min(1, "Title is required"),
  category: DocumentCategorySchema,
  description: z.string().optional(),
  audienceType: z
    .enum(["individual", "company", "department", "location"])
    .default("individual"),
  targetDepartmentId: z.guid().optional(),
  targetLocationId: z.guid().optional(),
  filename: z.string().min(1),
  // Free text rather than an enum: aliases such as image/jpg are normalised
  // and an unsupported type is answered with 415, not a schema error.
  mimeType: z.string().min(1).max(255),
  // No schema max: the route's body limit caps the string, and the upload
  // check works out the decoded size from its length before decoding, so an
  // oversized file gets 400 FILE_VALIDATION_ERROR rather than a generic 422.
  fileDataBase64: z.string().min(1, "File content is required"),
});
export type CreateDocumentRequest = z.infer<typeof CreateDocumentRequestSchema>;

export const BulkPayslipMatchItemSchema = z.object({
  filename: z.string(),
  matchedEmployeeId: z.guid().nullable(),
  employeeName: z.string().optional(),
  periodYearMonth: z.string().optional(),
  // "rejected": the file failed size/type validation and was not stored;
  // rejected files count towards unmatchedCount.
  status: z.enum(["matched", "unmatched", "ambiguous", "rejected"]),
  error: z.string().optional(),
});
export type BulkPayslipMatchItem = z.infer<typeof BulkPayslipMatchItemSchema>;

export const BulkPayslipReportSchema = z.object({
  totalFiles: z.number().int(),
  matchedCount: z.number().int(),
  unmatchedCount: z.number().int(),
  matches: z.array(BulkPayslipMatchItemSchema),
});
export type BulkPayslipReport = z.infer<typeof BulkPayslipReportSchema>;

export const BulkPayslipUploadRequestSchema = z.object({
  files: z
    .array(
      z.object({
        filename: z.string(),
        fileDataBase64: z.string(),
        mimeType: z.string().max(255).default("application/pdf"),
      }),
    )
    .max(BULK_PAYSLIP_MAX_FILES),
  dryRun: z.boolean().default(false),
});
export type BulkPayslipUploadRequest = z.infer<
  typeof BulkPayslipUploadRequestSchema
>;

/** Decrypted document data for an authorized download (DOC-001). */
export const DocumentDownloadSchema = z.object({
  id: z.guid(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  fileDataBase64: z.string().min(1),
});
export type DocumentDownload = z.infer<typeof DocumentDownloadSchema>;

/** DOC-001 replace: a new version of an existing document's file. */
export const ReplaceDocumentRequestSchema = CreateDocumentRequestSchema.pick({
  filename: true,
  mimeType: true,
  fileDataBase64: true,
});
export type ReplaceDocumentRequest = z.infer<
  typeof ReplaceDocumentRequestSchema
>;

/** One stored version of a document (DOC-001); no storage location. */
export const DocumentVersionItemSchema = z.object({
  id: z.guid(),
  documentId: z.guid(),
  versionNumber: z.number().int().min(1),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  uploadedById: z.guid(),
  createdAt: z.string().datetime(),
});
export type DocumentVersionItem = z.infer<typeof DocumentVersionItemSchema>;

/** Path of one version: `/documents/{id}/versions/{versionNumber}`. */
export const DocumentVersionParamsSchema = z.object({
  id: z.guid(),
  versionNumber: z.coerce.number().int().min(1).max(100_000),
});

// DOC-007: Document Templates
export const DocumentTemplateSchema = z.object({
  id: z.guid(),
  name: z.string(),
  category: z.string(),
  description: z.string().nullable().optional(),
  content: z.string(),
  createdById: z.guid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type DocumentTemplate = z.infer<typeof DocumentTemplateSchema>;

export const CreateDocumentTemplateSchema = z.object({
  name: z.string().min(1, "Template name is required"),
  category: z.string().min(1, "Category is required"),
  description: z.string().optional(),
  content: z.string().min(1, "Template content is required"),
});
export type CreateDocumentTemplate = z.infer<
  typeof CreateDocumentTemplateSchema
>;

export const RenderDocumentTemplateRequestSchema = z.object({
  employeeId: z.guid(),
  saveAsDocument: z.boolean().default(false),
  title: z.string().optional(),
  customFields: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional(),
});
export type RenderDocumentTemplateRequest = z.infer<
  typeof RenderDocumentTemplateRequestSchema
>;

export const RenderDocumentTemplateResponseSchema = z.object({
  renderedContent: z.string(),
  documentId: z.guid().optional(),
});
export type RenderDocumentTemplateResponse = z.infer<
  typeof RenderDocumentTemplateResponseSchema
>;
