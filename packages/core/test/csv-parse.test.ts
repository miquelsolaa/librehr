import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { detectCsvDelimiter, parseCsv } from "../src/index.js";

// EMP-006: files saved by spreadsheet programs follow RFC 4180, and a
// Spanish or Catalan Excel writes ';' as the separator.
describe("parseCsv (RFC 4180)", () => {
  it("splits plain fields and records", () => {
    expect(parseCsv("a,b,c\n1,2,3").rows).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("keeps a comma inside a quoted field", () => {
    expect(parseCsv('a,b\nAna,"Técnica, nivel 2"').rows).toEqual([
      ["a", "b"],
      ["Ana", "Técnica, nivel 2"],
    ]);
  });

  it("turns a doubled quote into one quote", () => {
    expect(parseCsv('t\n"Ana ""la jefa"" Puig"').rows).toEqual([
      ["t"],
      ['Ana "la jefa" Puig'],
    ]);
  });

  it("keeps line breaks inside a quoted field, LF and CRLF", () => {
    expect(parseCsv('a,b\r\n"line 1\r\nline 2",x\r\n').rows).toEqual([
      ["a", "b"],
      ["line 1\r\nline 2", "x"],
    ]);
    expect(parseCsv('a\n"one\ntwo"').rows).toEqual([["a"], ["one\ntwo"]]);
  });

  it("accepts CRLF, LF and a final line break", () => {
    expect(parseCsv("a,b\r\n1,2\r\n").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("strips a UTF-8 byte order mark", () => {
    expect(parseCsv("\uFEFFfirstName,email\nAna,a@x.test").rows[0]).toEqual([
      "firstName",
      "email",
    ]);
  });

  it("keeps empty fields, including a trailing one", () => {
    expect(parseCsv("a,,c,\n").rows).toEqual([["a", "", "c", ""]]);
  });

  it("keeps a blank line as an empty record, so indexes match rows", () => {
    const parsed = parseCsv('h\n"a\nb"\nc\n\nd');
    expect(parsed.rows).toEqual([["h"], ["a\nb"], ["c"], [""], ["d"]]);
  });

  it("reports an unterminated quote", () => {
    const parsed = parseCsv('a,b\n1,"never closed\n2,3');
    // Record 2 is where the quote opened; it swallows the rest of the file.
    expect(parsed.unterminatedQuoteRow).toBe(2);
  });

  it("uses ';' when the header has more semicolons than commas", () => {
    const parsed = parseCsv("nombre;apellido;email\nAna;Puig, Vila;a@x.test");
    expect(parsed.delimiter).toBe(";");
    expect(parsed.rows[1]).toEqual(["Ana", "Puig, Vila", "a@x.test"]);
  });

  it("ignores separators inside quotes when detecting", () => {
    expect(detectCsvDelimiter('"a;b;c",d,e')).toBe(",");
    expect(detectCsvDelimiter('"a,b,c";d')).toBe(";");
    expect(detectCsvDelimiter("\uFEFFa;b")).toBe(";");
    expect(detectCsvDelimiter("single")).toBe(",");
  });
});

/** Writes rows the way a spreadsheet does: quote only when needed. */
function writeCsv(rows: string[][], delimiter: "," | ";", eol: string): string {
  const cell = (v: string) =>
    v.includes(delimiter) || /["\r\n]/.test(v) || v === ""
      ? `"${v.replaceAll('"', '""')}"`
      : v;
  return rows.map((r) => r.map(cell).join(delimiter)).join(eol);
}

describe("parseCsv round trip (property)", () => {
  const text = fc.string({
    unit: fc.constantFrom("a", "Ñ", " ", ",", ";", '"', "\n", "\r\n", "x"),
    maxLength: 12,
  });

  it("reads back exactly what a spreadsheet wrote", () => {
    fc.assert(
      fc.property(
        fc.array(fc.array(text, { minLength: 1, maxLength: 5 }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.constantFrom<"," | ";">(",", ";"),
        fc.constantFrom("\n", "\r\n"),
        fc.boolean(),
        (rows, delimiter, eol, bom) => {
          const csv = (bom ? "\uFEFF" : "") + writeCsv(rows, delimiter, eol);
          const parsed = parseCsv(csv, { delimiter });
          expect(parsed.rows).toEqual(rows);
          expect(parsed.unterminatedQuoteRow).toBeNull();
        },
      ),
    );
  });

  it("never throws on arbitrary input", () => {
    fc.assert(
      fc.property(fc.string(), (input) => {
        const parsed = parseCsv(input);
        for (const row of parsed.rows) expect(row.length).toBeGreaterThan(0);
      }),
    );
  });
});
