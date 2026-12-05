import {
  MALWARE_DETECTED_CODE,
  MALWARE_SCAN_UNAVAILABLE_CODE,
  PAYLOAD_TOO_LARGE_CODE,
  UNSUPPORTED_MEDIA_TYPE_CODE,
  type DocumentFilePrecheck,
} from "@librehr/contracts";

/** Keys under the `documents` i18n namespace for upload failures. */
export type UploadErrorKey =
  | "uploadErrorTooLarge"
  | "uploadErrorUnsupportedType"
  | "uploadErrorEmpty"
  | "uploadErrorInvalidFile"
  | "uploadErrorRateLimited"
  | "uploadErrorMalware"
  | "uploadErrorScanUnavailable";

type Rejection = Extract<DocumentFilePrecheck, { ok: false }>["reason"];

/** Message for a file the client refused before sending it. */
export function precheckErrorKey(reason: Rejection): UploadErrorKey {
  switch (reason) {
    case "empty":
      return "uploadErrorEmpty";
    case "too_large":
      return "uploadErrorTooLarge";
    case "unsupported_type":
      return "uploadErrorUnsupportedType";
  }
}

/**
 * Maps the API's problem+json (thrown as-is by the generated client) to a
 * specific message; null means "use the generic upload error".
 */
export function uploadErrorKey(error: unknown): UploadErrorKey | null {
  if (typeof error !== "object" || error === null) return null;
  const { status, code } = error as { status?: unknown; code?: unknown };
  if (status === 413 || code === PAYLOAD_TOO_LARGE_CODE) {
    return "uploadErrorTooLarge";
  }
  if (status === 415 || code === UNSUPPORTED_MEDIA_TYPE_CODE) {
    return "uploadErrorUnsupportedType";
  }
  if (status === 429 || code === "RATE_LIMIT_EXCEEDED") {
    return "uploadErrorRateLimited";
  }
  if (code === MALWARE_DETECTED_CODE) return "uploadErrorMalware";
  if (code === MALWARE_SCAN_UNAVAILABLE_CODE) {
    return "uploadErrorScanUnavailable";
  }
  if (code === "FILE_VALIDATION_ERROR" || code === "INVALID_BASE64") {
    return "uploadErrorInvalidFile";
  }
  return null;
}

/** Reads a file as the bare base64 the upload endpoints expect. */
export function readFileAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("Could not read file data"));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}
