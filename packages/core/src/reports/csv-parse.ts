/** Field separators a spreadsheet CSV export uses (`;` in es/ca locales). */
export type CsvDelimiter = "," | ";";

export interface ParsedCsv {
  delimiter: CsvDelimiter;
  /**
   * One array of cells per record. A blank line is kept as `[""]`, so a
   * record's index + 1 is the row number a spreadsheet shows. A final line
   * break does not add a record.
   */
  rows: string[][];
  /** 1-based record where a quoted cell opened and never closed, else null. */
  unterminatedQuoteRow: number | null;
}

const BOM = "\uFEFF";

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/**
 * Picks the separator from the first record: `;` when it has more semicolons
 * than commas outside quotes, otherwise `,`. Excel in a Spanish or Catalan
 * locale saves "CSV" with semicolons.
 *
 * @example
 * detectCsvDelimiter("nombre;apellido;email"); // => ";"
 */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  for (const ch of stripBom(text)) {
    if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === "\n" || ch === "\r") break;
    else if (ch === ",") commas++;
    else if (ch === ";") semicolons++;
  }
  return semicolons > commas ? ";" : ",";
}

/**
 * Parses CSV text per RFC 4180: quoted cells may hold the separator, line
 * breaks and doubled quotes (`""` for `"`). Records end at CRLF, LF or a
 * lone CR. A leading UTF-8 byte order mark is dropped. Lenient where the RFC
 * is strict, as spreadsheet files are: a quote inside an unquoted cell and
 * text after a closing quote are kept as written. Cells are not trimmed.
 *
 * @example
 * parseCsv('name,title\nAna,"Técnica, nivel 2"').rows;
 * // => [["name", "title"], ["Ana", "Técnica, nivel 2"]]
 */
export function parseCsv(
  input: string,
  options: { delimiter?: CsvDelimiter | undefined } = {},
): ParsedCsv {
  const text = stripBom(input);
  const delimiter = options.delimiter ?? detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let quoteOpenedAt: number | null = null;
  // True once the current record has any content, even an empty cell.
  let inRecord = false;

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRecord = () => {
    endCell();
    rows.push(row);
    row = [];
    inRecord = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        quoteOpenedAt = null;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      quoteOpenedAt = rows.length + 1;
      inRecord = true;
    } else if (ch === delimiter) {
      endCell();
      inRecord = true;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else {
      cell += ch;
      inRecord = true;
    }
  }
  if (inRecord || cell !== "" || row.length > 0) endRecord();

  return { delimiter, rows, unterminatedQuoteRow: quoteOpenedAt };
}
