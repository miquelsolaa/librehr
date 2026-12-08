import { describe, expect, it } from "vitest";
import { csvDocument } from "../src/reports/csv-document.js";

describe("csvDocument", () => {
  it("writes a header and CRLF-terminated rows", () => {
    expect(csvDocument(["id", "name"], [["1", "Ana"]])).toBe(
      "id,name\r\n1,Ana\r\n",
    );
  });

  it("escapes formula-looking cells and quotes commas and quotes", () => {
    const csv = csvDocument(
      ["a", "b", "c"],
      [["=HYPERLINK(1)", 'Garcia, "Marta"', -3]],
    );
    expect(csv).toBe('a,b,c\r\n\'=HYPERLINK(1),"Garcia, ""Marta""",-3\r\n');
  });

  it("writes only the header for an empty result", () => {
    expect(csvDocument(["id"], [])).toBe("id\r\n");
  });
});
