import { describe, expect, it } from "vitest";
import {
  DOCUMENT_ALLOWED_MIME_TYPES,
  DOCUMENT_MAX_FILE_BYTES,
} from "@librehr/contracts";
import { ALLOWED_MIME_TYPES, MAX_FILE_SIZE_BYTES } from "@librehr/core";
import { decodeDocumentUpload } from "../src/lib/document-upload.js";

const pdf = Buffer.from("%PDF-1.7\n").toString("base64");

describe("decodeDocumentUpload (DOC-004)", () => {
  it("keeps the contracts limits in step with core", () => {
    expect(DOCUMENT_MAX_FILE_BYTES).toBe(MAX_FILE_SIZE_BYTES);
    expect([...DOCUMENT_ALLOWED_MIME_TYPES]).toEqual([...ALLOWED_MIME_TYPES]);
  });

  it("decodes a valid upload and returns the sniffed type", () => {
    const res = decodeDocumentUpload({
      filename: "../a.pdf",
      mimeType: "Application/PDF",
      fileDataBase64: pdf,
    });
    expect(res).toMatchObject({
      ok: true,
      sanitizedFilename: "a.pdf",
      mimeType: "application/pdf",
    });
    expect(res.ok && res.bytes.toString()).toBe("%PDF-1.7\n");
  });

  it.each([
    ["bad base64", "application/pdf", "%%%%", 400, "INVALID_BASE64"],
    ["empty file", "application/pdf", "", 400, "FILE_VALIDATION_ERROR"],
    ["unsupported type", "text/html", pdf, 415, "UNSUPPORTED_MEDIA_TYPE"],
    ["type mismatch", "image/png", pdf, 415, "UNSUPPORTED_MEDIA_TYPE"],
  ])("maps %s to %i %s", (_label, mimeType, data, status, code) => {
    expect(
      decodeDocumentUpload({
        filename: "a.pdf",
        mimeType,
        fileDataBase64: data,
      }),
    ).toMatchObject({ ok: false, status, code });
  });
});
