import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  base64DecodedLength,
  checkDocumentContent,
  checkDocumentUpload,
  matchBulkPayslips,
  rejectBulkPayslips,
  isCanonicalBase64,
  MAX_FILE_SIZE_BYTES,
  normalizeMimeType,
  sniffDocumentMime,
} from "../src/index.js";

const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((p) =>
      typeof p === "string" ? Array.from(p, (c) => c.charCodeAt(0)) : p,
    ),
  );

const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];

/** Minimal stored (uncompressed) ZIP with the given entry names. */
function zip(names: string[], comment = ""): Uint8Array {
  const local: number[] = [];
  const central: number[] = [];
  for (const name of names) {
    const offset = local.length;
    const nameBytes = Array.from(name, (c) => c.charCodeAt(0));
    local.push(
      ...u32(0x04034b50),
      ...Array<number>(22).fill(0),
      ...u16(nameBytes.length),
      ...u16(0),
      ...nameBytes,
    );
    central.push(
      ...u32(0x02014b50),
      ...Array<number>(24).fill(0),
      ...u16(nameBytes.length),
      ...u16(0),
      ...u16(0),
      ...Array<number>(8).fill(0),
      ...u32(offset),
      ...nameBytes,
    );
  }
  const eocd = [
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(names.length),
    ...u16(names.length),
    ...u32(central.length),
    ...u32(local.length),
    ...u16(comment.length),
    ...Array.from(comment, (c) => c.charCodeAt(0)),
  ];
  return new Uint8Array([...local, ...central, ...eocd]);
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

describe("sniffDocumentMime (DOC-004, REVIEW.md 3.2)", () => {
  it.each([
    ["PDF", bytes("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"), "application/pdf"],
    [
      "PNG",
      bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
      "image/png",
    ],
    ["JPEG (JFIF)", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 16]), "image/jpeg"],
    ["JPEG (Exif)", bytes([0xff, 0xd8, 0xff, 0xe1, 0, 16]), "image/jpeg"],
    ["WebP", bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 "), "image/webp"],
    [
      "DOCX",
      zip(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]),
      DOCX,
    ],
    [
      "DOCX with a ZIP comment",
      zip(["word/document.xml", "[Content_Types].xml"], "LibreOffice"),
      DOCX,
    ],
  ])("recognises %s", (_label, input, expected) => {
    expect(sniffDocumentMime(input)).toBe(expected);
  });

  it("finds a PDF header after leading bytes within the first 1024", () => {
    expect(sniffDocumentMime(bytes([0xef, 0xbb, 0xbf], "%PDF-1.4"))).toBe(
      "application/pdf",
    );
    const late = new Uint8Array(1100);
    late.set(bytes("%PDF-1.4"), 1050);
    expect(sniffDocumentMime(late)).toBeNull();
  });

  it.each([
    ["empty", new Uint8Array()],
    ["truncated PNG", bytes([0x89, 0x50, 0x4e, 0x47])],
    ["truncated JPEG", bytes([0xff, 0xd8])],
    ["truncated PDF", bytes("%PDF")],
    ["HTML", bytes("<!doctype html><script>alert(1)</script>")],
    ["SVG", bytes('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["executable", bytes("MZ\x90\x00\x03\x00\x00\x00")],
    ["RIFF that is not WebP", bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt ")],
    ["ZIP that is not a DOCX", zip(["readme.txt", "xl/workbook.xml"])],
    [
      "ZIP that only mentions DOCX names in its content",
      bytes("PK\x03\x04", "[Content_Types].xml word/document.xml"),
    ],
  ])("refuses %s", (_label, input) => {
    expect(sniffDocumentMime(input)).toBeNull();
  });
});

describe("normalizeMimeType", () => {
  it("lower-cases, drops parameters and maps aliases", () => {
    expect(normalizeMimeType("Image/JPG")).toBe("image/jpeg");
    expect(normalizeMimeType("image/pjpeg")).toBe("image/jpeg");
    expect(normalizeMimeType("application/pdf; charset=binary")).toBe(
      "application/pdf",
    );
  });
});

describe("base64 helpers", () => {
  it("decoded length matches Buffer for every canonical encoding", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 300 }), (data) => {
        const encoded = b64(data);
        expect(isCanonicalBase64(encoded)).toBe(true);
        expect(base64DecodedLength(encoded)).toBe(
          Buffer.from(encoded, "base64").length,
        );
      }),
    );
  });

  it("rejects strings with characters outside the alphabet", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 1, maxLength: 60 }),
        fc.constantFrom(" ", "\n", "-", "_", "*", ".", "é"),
        fc.nat(),
        (data, bad, pos) => {
          const encoded = b64(data);
          const at = pos % encoded.length;
          const tampered =
            encoded.slice(0, at) + bad + encoded.slice(at + bad.length);
          expect(isCanonicalBase64(tampered)).toBe(false);
        },
      ),
    );
  });

  it("rejects unpadded, misplaced padding and non-zero unused bits", () => {
    expect(isCanonicalBase64("JVBERi0")).toBe(false);
    expect(isCanonicalBase64("JV=ERi0=")).toBe(false);
    expect(isCanonicalBase64("JVBERi1=")).toBe(false);
    expect(isCanonicalBase64("QR==")).toBe(false);
    expect(isCanonicalBase64("")).toBe(true);
  });
});

describe("checkDocumentUpload", () => {
  const pdf = b64(bytes("%PDF-1.7\n"));

  it("accepts a well-formed upload and reports its decoded size", () => {
    expect(checkDocumentUpload("../x/a.pdf", "application/pdf", pdf)).toEqual({
      ok: true,
      sanitizedFilename: "a.pdf",
      declaredMimeType: "application/pdf",
      sizeBytes: 9,
    });
  });

  it("normalises an aliased declared type", () => {
    const res = checkDocumentUpload("a.jpg", "image/jpg", pdf);
    expect(res).toMatchObject({ ok: true, declaredMimeType: "image/jpeg" });
  });

  it("refuses an unsupported declared type", () => {
    expect(checkDocumentUpload("a.svg", "image/svg+xml", pdf)).toMatchObject({
      ok: false,
      reason: "unsupported_type",
    });
  });

  it("refuses non-canonical base64", () => {
    expect(
      checkDocumentUpload("a.pdf", "application/pdf", "JVBE Ri0="),
    ).toMatchObject({ ok: false, reason: "invalid_base64" });
  });

  it("refuses an empty file", () => {
    expect(checkDocumentUpload("a.pdf", "application/pdf", "")).toMatchObject({
      ok: false,
      reason: "invalid_file",
    });
  });

  it("refuses an oversized file from its length, without decoding", () => {
    const length = (Math.ceil(MAX_FILE_SIZE_BYTES / 3) + 1) * 4;
    expect(
      checkDocumentUpload("a.pdf", "application/pdf", "A".repeat(length)),
    ).toMatchObject({ ok: false, reason: "invalid_file" });
  });
});

describe("checkDocumentContent", () => {
  it("returns the sniffed type when it matches the declared one", () => {
    expect(checkDocumentContent("application/pdf", bytes("%PDF-1.4"))).toEqual({
      ok: true,
      mimeType: "application/pdf",
    });
  });

  it("refuses HTML declared as PNG", () => {
    expect(
      checkDocumentContent("image/png", bytes("<html><body>")),
    ).toMatchObject({ ok: false, reason: "unsupported_type" });
  });

  it("refuses an executable declared as PDF", () => {
    expect(
      checkDocumentContent("application/pdf", bytes("MZ\x90\x00")),
    ).toMatchObject({ ok: false, reason: "unsupported_type" });
  });

  it("refuses an allowed type declared as another allowed type", () => {
    expect(checkDocumentContent("image/png", bytes("%PDF-1.4"))).toMatchObject({
      ok: false,
      reason: "type_mismatch",
    });
  });
});

describe("rejectBulkPayslips (DOC-005)", () => {
  const employees = [
    {
      id: "emp-1",
      firstName: "Carles",
      lastName: "Puig",
      nationalId: "12345678Z",
      email: "cpuig@librehr.test",
    },
  ];

  it("turns a rejected matched file into a rejected, unmatched entry", () => {
    const report = matchBulkPayslips(
      ["nomina_12345678Z_2026-05.pdf", "nomina_12345678Z_2026-06.pdf"],
      employees,
    );
    const result = rejectBulkPayslips(
      report,
      new Map([[1, "Unsupported file type"]]),
    );
    expect(result.matchedCount).toBe(1);
    expect(result.unmatchedCount).toBe(1);
    expect(result.matches[0]?.status).toBe("matched");
    expect(result.matches[1]).toMatchObject({
      status: "rejected",
      matchedEmployeeId: null,
      error: "Unsupported file type",
    });
  });

  it("returns the same counts when nothing is rejected", () => {
    const report = matchBulkPayslips(["x.pdf"], employees);
    expect(rejectBulkPayslips(report, new Map())).toEqual(report);
  });
});
