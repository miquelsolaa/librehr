import {
  checkDocumentContent,
  checkDocumentUpload,
  type AllowedMimeType,
  type DocumentUploadRejectionReason,
} from "@librehr/core";
import { UNSUPPORTED_MEDIA_TYPE_CODE } from "@librehr/contracts";

export interface DecodedUpload {
  ok: true;
  bytes: Buffer;
  sanitizedFilename: string;
  /** The sniffed type, which is what gets stored (sec-edge D3). */
  mimeType: AllowedMimeType;
}

export interface UploadRejection {
  ok: false;
  /** 422 only for a file the malware scan flagged (lib/document-scan.ts). */
  status: 400 | 415 | 422;
  code: string;
  title: string;
  detail: string;
}

const REJECTIONS: Record<
  DocumentUploadRejectionReason,
  Pick<UploadRejection, "status" | "code" | "title">
> = {
  invalid_file: {
    status: 400,
    code: "FILE_VALIDATION_ERROR",
    title: "Validation Error",
  },
  invalid_base64: {
    status: 400,
    code: "INVALID_BASE64",
    title: "Bad Request",
  },
  unsupported_type: {
    status: 415,
    code: UNSUPPORTED_MEDIA_TYPE_CODE,
    title: "Unsupported Media Type",
  },
  type_mismatch: {
    status: 415,
    code: UNSUPPORTED_MEDIA_TYPE_CODE,
    title: "Unsupported Media Type",
  },
};

/**
 * Validates and decodes one base64 upload (DOC-004). Size, filename,
 * declared type and base64 shape are checked before decoding; the decoded
 * bytes are then sniffed and must match the declared type. Used by single
 * uploads and by each file of a bulk payslip upload, so both paths apply
 * the same rules.
 */
export function decodeDocumentUpload(input: {
  filename: string;
  mimeType: string;
  fileDataBase64: string;
}): DecodedUpload | UploadRejection {
  const envelope = checkDocumentUpload(
    input.filename,
    input.mimeType,
    input.fileDataBase64,
  );
  if (!envelope.ok) {
    return {
      ok: false,
      ...REJECTIONS[envelope.reason],
      detail: envelope.error,
    };
  }
  const bytes = Buffer.from(input.fileDataBase64, "base64");
  const content = checkDocumentContent(envelope.declaredMimeType, bytes);
  if (!content.ok) {
    return { ok: false, ...REJECTIONS[content.reason], detail: content.error };
  }
  return {
    ok: true,
    bytes,
    sanitizedFilename: envelope.sanitizedFilename,
    mimeType: content.mimeType,
  };
}
