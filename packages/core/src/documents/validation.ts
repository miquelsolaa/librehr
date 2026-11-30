import { base64DecodedLength, isCanonicalBase64 } from "./base64.js";
import { normalizeMimeType, sniffDocumentMime } from "./sniff.js";

export const ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];

export const MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

export interface FileValidationResult {
  valid: boolean;
  sanitizedFilename: string;
  error?: string | undefined;
}

const FALLBACK_FILENAME = "unnamed_document";

// Strips any directory part and every character outside [a-zA-Z0-9._-], so
// the result is safe to use as the last segment of a storage key. Returns
// null when nothing usable is left.
function stripFilename(filename: string): string | null {
  const sanitized = filename
    .replace(/^.*[\\/]/, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 150);
  return !sanitized || sanitized === "." || sanitized === ".."
    ? null
    : sanitized;
}

/**
 * Makes a client-supplied filename safe to embed in a storage key: no
 * directory part, no traversal, only `[a-zA-Z0-9._-]`, at most 150 chars.
 *
 * @example
 * sanitizeDocumentFilename("../../etc/2026-05 nómina.pdf"); // "2026-05_n_mina.pdf"
 * sanitizeDocumentFilename(".."); // "unnamed_document"
 */
export function sanitizeDocumentFilename(filename: string): string {
  return stripFilename(filename) ?? FALLBACK_FILENAME;
}

/**
 * Validates file MIME type, size limit, and sanitizes filenames to prevent path traversal.
 */
export function validateDocumentFile(
  filename: string,
  mimeType: string,
  sizeBytes: number,
): FileValidationResult {
  // 1. Sanitize filename: strip directory traversal and dangerous characters
  const sanitizedFilename = stripFilename(filename);

  if (sanitizedFilename === null) {
    return {
      valid: false,
      sanitizedFilename: FALLBACK_FILENAME,
      error: "Invalid filename",
    };
  }

  // 2. MIME type check
  if (!ALLOWED_MIME_TYPES.includes(mimeType as AllowedMimeType)) {
    return {
      valid: false,
      sanitizedFilename,
      error: `Unsupported file type: ${mimeType}. Allowed types: PDF, PNG, JPEG, WebP, DOCX.`,
    };
  }

  // 3. File size check
  if (sizeBytes <= 0 || sizeBytes > MAX_FILE_SIZE_BYTES) {
    return {
      valid: false,
      sanitizedFilename,
      error: `File size exceeds the 15 MB limit (size: ${Math.round(sizeBytes / 1024)} KB).`,
    };
  }

  return {
    valid: true,
    sanitizedFilename,
  };
}

/** Why an upload was refused; the API maps each to a status and code. */
export type DocumentUploadRejectionReason =
  "invalid_file" | "invalid_base64" | "unsupported_type" | "type_mismatch";

export interface DocumentUploadRejection {
  ok: false;
  reason: DocumentUploadRejectionReason;
  error: string;
}

export interface DocumentUploadEnvelope {
  ok: true;
  sanitizedFilename: string;
  declaredMimeType: AllowedMimeType;
  sizeBytes: number;
}

const UNSUPPORTED_TYPE_MESSAGE =
  "Unsupported file type. Allowed types: PDF, PNG, JPEG, WebP, DOCX.";

/**
 * Checks a base64 upload before it is decoded: filename, declared type
 * (aliases normalised), base64 well-formedness and the decoded size, which
 * is computed from the string length so an oversized file is refused
 * without allocating it (DOC-004).
 *
 * @example
 * checkDocumentUpload("a.pdf", "application/pdf", "JVBERi0=");
 * // { ok: true, sanitizedFilename: "a.pdf", declaredMimeType: "application/pdf", sizeBytes: 5 }
 */
export function checkDocumentUpload(
  filename: string,
  declaredMimeType: string,
  fileDataBase64: string,
): DocumentUploadEnvelope | DocumentUploadRejection {
  const mimeType = normalizeMimeType(declaredMimeType);
  if (!isAllowedMimeType(mimeType)) {
    return {
      ok: false,
      reason: "unsupported_type",
      error: UNSUPPORTED_TYPE_MESSAGE,
    };
  }
  if (!isCanonicalBase64(fileDataBase64)) {
    return {
      ok: false,
      reason: "invalid_base64",
      error: "Invalid base64 encoding",
    };
  }
  const sizeBytes = base64DecodedLength(fileDataBase64);
  const result = validateDocumentFile(filename, mimeType, sizeBytes);
  if (!result.valid) {
    return {
      ok: false,
      reason: "invalid_file",
      error: result.error ?? "Invalid file",
    };
  }
  return {
    ok: true,
    sanitizedFilename: result.sanitizedFilename,
    declaredMimeType: mimeType,
    sizeBytes,
  };
}

/**
 * Compares the decoded bytes with the declared type. A file whose content
 * is not an allowed type, or is a different allowed type than declared, is
 * refused rather than stored under a wrong label (sec-edge decision D3).
 * The returned type is the sniffed one, which is what gets stored.
 *
 * @example
 * checkDocumentContent("image/png", new TextEncoder().encode("%PDF-1.7"));
 * // { ok: false, reason: "type_mismatch", ... }
 */
export function checkDocumentContent(
  declaredMimeType: AllowedMimeType,
  bytes: Uint8Array,
): { ok: true; mimeType: AllowedMimeType } | DocumentUploadRejection {
  const sniffed = sniffDocumentMime(bytes);
  if (sniffed === null) {
    return {
      ok: false,
      reason: "unsupported_type",
      error:
        "File content is not a supported type. Allowed types: PDF, PNG, JPEG, WebP, DOCX.",
    };
  }
  if (sniffed !== declaredMimeType) {
    return {
      ok: false,
      reason: "type_mismatch",
      error: `File content (${sniffed}) does not match the declared type (${declaredMimeType}).`,
    };
  }
  return { ok: true, mimeType: sniffed };
}

function isAllowedMimeType(mimeType: string): mimeType is AllowedMimeType {
  return (ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType);
}
