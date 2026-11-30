import type { AllowedMimeType } from "./validation.js";

// Content sniffing for the upload allowlist (REVIEW.md 3.2 "sniffed MIME").
// Hand-written for the five allowed formats instead of a file-type library
// (sec-edge decision D4).

const PDF_SEARCH_WINDOW = 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const DOCX_MIME: AllowedMimeType =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// ZIP record signatures (little-endian "PK\x05\x06" and "PK\x01\x02").
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50;
const EOCD_MIN_SIZE = 22;
const MAX_ZIP_COMMENT = 0xffff;
const CENTRAL_ENTRY_FIXED_SIZE = 46;

const MIME_ALIASES: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "application/x-pdf": "application/pdf",
};

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0) {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((b, i) => bytes[at + i] === b);
}

function ascii(s: string): number[] {
  return Array.from(s, (ch) => ch.charCodeAt(0));
}

function indexOfAscii(bytes: Uint8Array, needle: string, limit: number) {
  const pattern = ascii(needle);
  const end = Math.min(bytes.length, limit) - pattern.length;
  for (let i = 0; i <= end; i++) {
    if (startsWith(bytes, pattern, i)) return i;
  }
  return -1;
}

function readU16(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
}

function readU32(bytes: Uint8Array, at: number): number {
  return (readU16(bytes, at) | (readU16(bytes, at + 2) << 16)) >>> 0;
}

function decodeName(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/**
 * Reads the ZIP central directory (located through the end-of-central-
 * directory record) and returns the entry names, or null when the bytes
 * are not a well-formed ZIP. The central directory is authoritative, so
 * stray text inside compressed entries cannot fake a name.
 */
function zipEntryNames(bytes: Uint8Array): string[] | null {
  const earliest = Math.max(0, bytes.length - EOCD_MIN_SIZE - MAX_ZIP_COMMENT);
  for (let eocd = bytes.length - EOCD_MIN_SIZE; eocd >= earliest; eocd--) {
    if (readU32(bytes, eocd) !== EOCD_SIGNATURE) continue;
    const entryCount = readU16(bytes, eocd + 10);
    const dirSize = readU32(bytes, eocd + 12);
    const dirOffset = readU32(bytes, eocd + 16);
    if (dirOffset + dirSize > eocd) return null;

    const names: string[] = [];
    let at = dirOffset;
    for (let i = 0; i < entryCount; i++) {
      if (at + CENTRAL_ENTRY_FIXED_SIZE > eocd) return null;
      if (readU32(bytes, at) !== CENTRAL_ENTRY_SIGNATURE) return null;
      const nameLength = readU16(bytes, at + 28);
      const extraLength = readU16(bytes, at + 30);
      const commentLength = readU16(bytes, at + 32);
      names.push(decodeName(bytes, at + CENTRAL_ENTRY_FIXED_SIZE, nameLength));
      at += CENTRAL_ENTRY_FIXED_SIZE + nameLength + extraLength + commentLength;
    }
    return names;
  }
  return null;
}

function isDocx(bytes: Uint8Array): boolean {
  if (!startsWith(bytes, ascii("PK\x03\x04"))) return false;
  const names = zipEntryNames(bytes);
  if (!names) return false;
  return (
    names.includes("[Content_Types].xml") &&
    names.some((n) => n.startsWith("word/"))
  );
}

/**
 * Identifies an allowed document type from its leading bytes (and, for
 * DOCX, its ZIP directory). Returns null for anything else, including
 * empty or truncated files.
 *
 * @example
 * sniffDocumentMime(new TextEncoder().encode("%PDF-1.7\n...")); // "application/pdf"
 * sniffDocumentMime(new TextEncoder().encode("<svg/>")); // null
 */
export function sniffDocumentMime(bytes: Uint8Array): AllowedMimeType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8))
    return "image/webp";
  // Some generators put a BOM or junk before the header; readers accept the
  // header anywhere in the first 1024 bytes.
  if (indexOfAscii(bytes, "%PDF-", PDF_SEARCH_WINDOW) !== -1)
    return "application/pdf";
  if (isDocx(bytes)) return DOCX_MIME;
  return null;
}

/**
 * Lower-cases a declared MIME type, drops parameters and maps common
 * aliases to the canonical name used by the allowlist.
 *
 * @example
 * normalizeMimeType("Image/JPG"); // "image/jpeg"
 * normalizeMimeType("application/pdf; charset=binary"); // "application/pdf"
 */
export function normalizeMimeType(declared: string): string {
  const base = (declared.split(";")[0] ?? "").trim().toLowerCase();
  return MIME_ALIASES[base] ?? base;
}
