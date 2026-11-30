import {
  BULK_PAYSLIP_MAX_FILES,
  DOCUMENT_ALLOWED_MIME_TYPES,
  DOCUMENT_MAX_FILE_BYTES,
  type BulkPayslipReport,
} from "./documents.js";

/**
 * Largest POST /v1/documents/payslips/bulk body the API accepts (decision D5).
 * The API body limit reads this constant, so the web batching below and the
 * server limit cannot drift apart.
 */
export const BULK_PAYSLIP_MAX_REQUEST_BYTES = 50 * 1024 * 1024;

export type DocumentAllowedMimeType =
  (typeof DOCUMENT_ALLOWED_MIME_TYPES)[number];

/** The bits of a browser `File` the pre-checks read. */
export interface UploadFileInfo {
  name: string;
  size: number;
  type: string;
}

export type DocumentFilePrecheck =
  | { ok: true; mimeType: DocumentAllowedMimeType }
  | { ok: false; reason: "empty" | "too_large" | "unsupported_type" };

const MIME_BY_EXTENSION: Readonly<Record<string, DocumentAllowedMimeType>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** `accept` attribute for file inputs that feed POST /v1/documents. */
export const DOCUMENT_UPLOAD_ACCEPT = [
  ...Object.keys(MIME_BY_EXTENSION).map((ext) => `.${ext}`),
  ...DOCUMENT_ALLOWED_MIME_TYPES,
].join(",");

const GENERIC_BINARY = "application/octet-stream";

function isAllowedMime(value: string): value is DocumentAllowedMimeType {
  return (DOCUMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(value);
}

/**
 * Client-side check before a file is read into memory. It mirrors the API's
 * size and type rules so obvious mistakes never leave the browser; the API
 * still sniffs the bytes, which is the check that counts. Browsers often
 * report an empty or generic type (DOCX on some systems), so the extension is the
 * fallback, and the returned type is what the client should declare.
 */
export function precheckDocumentFile(
  file: UploadFileInfo,
): DocumentFilePrecheck {
  if (file.size <= 0) return { ok: false, reason: "empty" };
  if (file.size > DOCUMENT_MAX_FILE_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  const declared = file.type.trim().toLowerCase();
  const normalized = declared === "image/jpg" ? "image/jpeg" : declared;
  if (isAllowedMime(normalized)) return { ok: true, mimeType: normalized };
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  const byExt = ext ? MIME_BY_EXTENSION[ext] : undefined;
  if (byExt && (declared === "" || declared === GENERIC_BINARY)) {
    return { ok: true, mimeType: byExt };
  }
  return { ok: false, reason: "unsupported_type" };
}

/** Room for the JSON envelope (`{"files":[...],"dryRun":false}`). */
const BULK_ENVELOPE_BYTES = 1024;
/** Per-file JSON keys, quotes and a mime type, plus escaped filename chars. */
const BULK_FILE_OVERHEAD_BYTES = 256;

/** Upper bound of one file's share of the bulk JSON body. */
function bulkFileBodyBytes(file: UploadFileInfo): number {
  // JSON escaping can grow a filename up to 6x (\uXXXX per character).
  return (
    Math.ceil(file.size / 3) * 4 +
    file.name.length * 6 +
    BULK_FILE_OVERHEAD_BYTES
  );
}

/**
 * Splits payslips into requests that each stay under the API's file-count
 * and body-size limits, keeping the original order. Every file must already
 * pass {@link precheckDocumentFile}, so each fits in a batch on its own.
 */
export function planBulkPayslipBatches<T extends UploadFileInfo>(
  files: readonly T[],
  limits: { maxFiles?: number; maxRequestBytes?: number } = {},
): T[][] {
  const maxFiles = limits.maxFiles ?? BULK_PAYSLIP_MAX_FILES;
  const budget =
    (limits.maxRequestBytes ?? BULK_PAYSLIP_MAX_REQUEST_BYTES) -
    BULK_ENVELOPE_BYTES;
  const batches: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const file of files) {
    const cost = bulkFileBodyBytes(file);
    if (
      current.length > 0 &&
      (current.length >= maxFiles || used + cost > budget)
    ) {
      batches.push(current);
      current = [];
      used = 0;
    }
    current.push(file);
    used += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Combines the reports of several bulk requests into one, in order. */
export function mergeBulkPayslipReports(
  reports: readonly BulkPayslipReport[],
): BulkPayslipReport {
  return {
    totalFiles: reports.reduce((n, r) => n + r.totalFiles, 0),
    matchedCount: reports.reduce((n, r) => n + r.matchedCount, 0),
    unmatchedCount: reports.reduce((n, r) => n + r.unmatchedCount, 0),
    matches: reports.flatMap((r) => r.matches),
  };
}
