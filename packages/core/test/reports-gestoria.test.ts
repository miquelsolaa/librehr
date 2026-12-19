import { describe, expect, it } from "vitest";
import {
  buildGestoriaRow,
  buildXlsx,
  crc32,
  GESTORIA_DEFAULT_COLUMNS,
  GESTORIA_DEFAULT_LABELS,
  gestoriaTable,
  tableCsv,
  zipStored,
  type GestoriaRowInput,
} from "../src/index.js";

const base: GestoriaRowInput = {
  period: "2026-03",
  startDate: "2026-03-01",
  endDate: "2026-03-31",
  employeeId: "e1",
  nationalId: "12345678Z",
  firstName: "Maria",
  lastName: "Garcia Lopez",
  contractType: "indefinido",
  employmentPeriods: null,
  plannedDays: 21,
  absences: [],
  timesheetDays: [],
};

describe("buildGestoriaRow (RPT-002)", () => {
  it("sums absences by category and unpaid absences across categories", () => {
    const row = buildGestoriaRow({
      ...base,
      absences: [
        { category: "vacation", isPaid: true, days: 2 },
        { category: "sick", isPaid: true, days: 0.5 },
        { category: "parental", isPaid: false, days: 3 },
        { category: "unpaid", isPaid: false, days: 1 },
      ],
    });
    expect(row).toMatchObject({
      vacationDays: 2,
      sickDays: 0.5,
      parentalDays: 3,
      unpaidDays: 1,
      unpaidAbsenceDays: 4,
      otherDays: 0,
    });
  });

  it("counts calendar days employed, including a mid-month start", () => {
    expect(buildGestoriaRow(base).employedDays).toBe(31);
    expect(
      buildGestoriaRow({
        ...base,
        employmentPeriods: [{ start: "2026-03-16", end: null }],
      }).employedDays,
    ).toBe(16);
    expect(
      buildGestoriaRow({
        ...base,
        startDate: "2028-02-01",
        endDate: "2028-02-29",
      }).employedDays,
    ).toBe(29);
  });

  it("computes worked days and net overtime hours after days off", () => {
    // The timesheet already expects nothing on the day off (TIM-004).
    const row = buildGestoriaRow({
      ...base,
      timesheetDays: [
        { date: "2026-03-02", totalWorkedMinutes: 600, expectedHours: 8 },
        { date: "2026-03-03", totalWorkedMinutes: 0, expectedHours: 0 },
        { date: "2026-03-04", totalWorkedMinutes: 510, expectedHours: 8 },
      ],
    });
    expect(row).toMatchObject({
      workedDays: 2,
      workedHours: 18.5,
      expectedHours: 16,
      overtimeHours: 2.5,
    });
  });

  it("leaves time columns empty without a schedule", () => {
    expect(buildGestoriaRow({ ...base, timesheetDays: null })).toMatchObject({
      workedDays: null,
      workedHours: null,
      overtimeHours: null,
    });
  });
});

describe("gestoria table and CSV (RPT-002)", () => {
  it("follows the column mapping's order and labels", () => {
    const row = buildGestoriaRow(base);
    const table = gestoriaTable(
      [row],
      [
        { key: "lastName", label: "Cognoms" },
        { key: "nationalId", label: "DNI" },
      ],
    );
    expect(table).toEqual([
      ["Cognoms", "DNI"],
      ["Garcia Lopez", "12345678Z"],
    ]);
  });

  it("writes the default columns as RFC 4180 CSV", () => {
    const columns = GESTORIA_DEFAULT_COLUMNS.map((key) => ({
      key,
      label: GESTORIA_DEFAULT_LABELS[key],
    }));
    const csv = tableCsv(gestoriaTable([buildGestoriaRow(base)], columns));
    expect(csv.split("\r\n")[0]).toBe(
      "Periodo,Id_Empleado,Apellidos,Nombre,Tipo_Contrato,Dias_Alta,Dias_Trabajados,Dias_Vacaciones,Dias_Permiso_Retribuido,Dias_IT,Dias_Nacimiento_Cuidado,Dias_No_Retribuidos,Dias_Otras_Ausencias,Horas_Extras",
    );
    expect(csv.split("\r\n")[1]).toBe(
      `2026-03,${base.employeeId},Garcia Lopez,Maria,indefinido,31,0,0,0,0,0,0,0,0`,
    );
  });

  it("neutralizes formulas and quotes separators in text cells", () => {
    const csv = tableCsv([["=1+1", "@cmd", "Alex\rLee", "a,b", -1.5, null]]);
    expect(csv).toBe(`'=1+1,'@cmd,"Alex\rLee","a,b",-1.5,\r\n`);
  });
});

/** Reads the entries of a ZIP produced by zipStored (stored or deflated). */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(
      bytes.subarray(at + 46, at + 46 + nameLength),
    );
    const localName = view.getUint16(offset + 26, true);
    const start = offset + 30 + localName;
    expect(method).toBe(0);
    const data = bytes.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    files.set(name, new TextDecoder().decode(data));
    at += 46 + nameLength;
  }
  return files;
}

describe("xlsx writer (RPT-002)", () => {
  it("matches the CRC-32 check value for an ASCII test vector", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("round-trips stored entries", () => {
    const encoder = new TextEncoder();
    const files = unzip(
      zipStored([
        { name: "a.txt", data: encoder.encode("hola") },
        { name: "dir/ç.xml", data: encoder.encode("<x/>") },
      ]),
    );
    expect([...files]).toEqual([
      ["a.txt", "hola"],
      ["dir/ç.xml", "<x/>"],
    ]);
  });

  it("builds a workbook with inline text and numeric cells", () => {
    const files = unzip(
      buildXlsx("Gestoría 2026-03", [
        ["Nombre", "Dias"],
        ["=1+1 & <b>", 2.5],
        ["Null", null],
      ]),
    );
    expect([...files.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/worksheets/sheet1.xml",
    ]);
    expect(files.get("xl/workbook.xml")).toContain(
      '<sheet name="Gestoría 2026-03"',
    );
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain(
      '<c r="A2" t="inlineStr"><is><t xml:space="preserve">=1+1 &amp; &lt;b&gt;</t></is></c>',
    );
    expect(sheet).toContain('<c r="B2"><v>2.5</v></c>');
    expect(sheet).toContain('<row r="3"><c r="A3" t="inlineStr">');
    expect(sheet).not.toContain('r="B3"');
  });
});
