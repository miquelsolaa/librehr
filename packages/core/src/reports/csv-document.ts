import { type CsvValue, csvCell } from "./csv.js";

/**
 * A whole CSV file: a header row and data rows, every cell escaped with
 * {@link csvCell} (formula guard and RFC 4180 quoting), CRLF line endings and
 * a trailing CRLF. Shared by the EMP-001 directory and ADM-002 audit exports.
 *
 * @example
 * csvDocument(["name", "note"], [["Ana", "=1+1"]]);
 * // => 'name,note\r\nAna,\'=1+1\r\n'
 */
export function csvDocument(
  columns: readonly string[],
  rows: readonly (readonly CsvValue[])[],
): string {
  const lines = [
    columns.map((c) => csvCell(c)),
    ...rows.map((row) => row.map((v) => csvCell(v))),
  ];
  return `${lines.map((line) => line.join(",")).join("\r\n")}\r\n`;
}
