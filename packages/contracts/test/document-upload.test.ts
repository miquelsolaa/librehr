import { describe, expect, it } from "vitest";
import {
  BULK_PAYSLIP_MAX_FILES,
  BULK_PAYSLIP_MAX_REQUEST_BYTES,
  DOCUMENT_MAX_FILE_BYTES,
  DOCUMENT_UPLOAD_ACCEPT,
  mergeBulkPayslipReports,
  planBulkPayslipBatches,
  precheckDocumentFile,
} from "../src/index.js";

const MIB = 1024 * 1024;
const file = (name: string, size: number, type = "application/pdf") => ({
  name,
  size,
  type,
});

describe("precheckDocumentFile", () => {
  it("accepts every allowed type and returns the type to declare", () => {
    expect(precheckDocumentFile(file("a.pdf", 10))).toEqual({
      ok: true,
      mimeType: "application/pdf",
    });
    expect(precheckDocumentFile(file("a.jpg", 10, "image/jpg"))).toEqual({
      ok: true,
      mimeType: "image/jpeg",
    });
  });

  it("falls back to the extension when the browser reports no type", () => {
    expect(precheckDocumentFile(file("Contract.DOCX", 10, ""))).toEqual({
      ok: true,
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(
      precheckDocumentFile(file("scan.webp", 10, "application/octet-stream")),
    ).toEqual({ ok: true, mimeType: "image/webp" });
  });

  it("refuses unsupported types, even with an allowed-looking extension", () => {
    expect(precheckDocumentFile(file("notes.txt", 10, "text/plain"))).toEqual({
      ok: false,
      reason: "unsupported_type",
    });
    expect(precheckDocumentFile(file("page.pdf", 10, "text/html"))).toEqual({
      ok: false,
      reason: "unsupported_type",
    });
    expect(precheckDocumentFile(file("noext", 10, ""))).toEqual({
      ok: false,
      reason: "unsupported_type",
    });
  });

  it("refuses empty files and files over the API limit", () => {
    expect(precheckDocumentFile(file("a.pdf", 0))).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(
      precheckDocumentFile(file("a.pdf", DOCUMENT_MAX_FILE_BYTES)),
    ).toEqual({ ok: true, mimeType: "application/pdf" });
    expect(
      precheckDocumentFile(file("a.pdf", DOCUMENT_MAX_FILE_BYTES + 1)),
    ).toEqual({ ok: false, reason: "too_large" });
  });

  it("offers an accept list covering extensions and types", () => {
    expect(DOCUMENT_UPLOAD_ACCEPT).toContain(".docx");
    expect(DOCUMENT_UPLOAD_ACCEPT).toContain("application/pdf");
  });
});

describe("planBulkPayslipBatches", () => {
  it("keeps small sets in one request", () => {
    const files = [file("a.pdf", 100), file("b.pdf", 200)];
    expect(planBulkPayslipBatches(files)).toEqual([files]);
    expect(planBulkPayslipBatches([])).toEqual([]);
  });

  it("splits at the file-count limit, keeping order", () => {
    const files = Array.from(
      { length: BULK_PAYSLIP_MAX_FILES * 2 + 1 },
      (_, i) => file(`${i}.pdf`, 1000),
    );
    const batches = planBulkPayslipBatches(files);
    expect(batches.map((b) => b.length)).toEqual([
      BULK_PAYSLIP_MAX_FILES,
      BULK_PAYSLIP_MAX_FILES,
      1,
    ]);
    expect(batches.flat()).toEqual(files);
  });

  it("keeps every request's base64 body under the API limit", () => {
    const files = Array.from({ length: 12 }, (_, i) =>
      file(`${i}.pdf`, DOCUMENT_MAX_FILE_BYTES - i),
    );
    const batches = planBulkPayslipBatches(files);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      // Base64 needs no JSON escaping, so the body length is the envelope
      // plus each file's base64 length; building the ~20 MiB strings made
      // this test time out on CI runners.
      const envelope = JSON.stringify({
        files: batch.map((f) => ({
          filename: f.name,
          fileDataBase64: "",
          mimeType: f.type,
        })),
        dryRun: false,
      }).length;
      const base64 = batch.reduce((n, f) => n + Math.ceil(f.size / 3) * 4, 0);
      expect(envelope + base64).toBeLessThanOrEqual(
        BULK_PAYSLIP_MAX_REQUEST_BYTES,
      );
    }
    expect(batches.flat()).toEqual(files);
  });

  it("honours smaller limits", () => {
    const files = [file("a.pdf", 3 * MIB), file("b.pdf", 3 * MIB)];
    expect(planBulkPayslipBatches(files, { maxRequestBytes: 5 * MIB })).toEqual(
      [[files[0]], [files[1]]],
    );
  });
});

describe("mergeBulkPayslipReports", () => {
  it("adds counts and concatenates matches in order", () => {
    const row = (filename: string) => ({
      filename,
      matchedEmployeeId: null,
      status: "unmatched" as const,
    });
    expect(
      mergeBulkPayslipReports([
        {
          totalFiles: 2,
          matchedCount: 1,
          unmatchedCount: 1,
          matches: [row("a")],
        },
        {
          totalFiles: 1,
          matchedCount: 0,
          unmatchedCount: 1,
          matches: [row("b")],
        },
      ]),
    ).toEqual({
      totalFiles: 3,
      matchedCount: 1,
      unmatchedCount: 2,
      matches: [row("a"), row("b")],
    });
  });
});
