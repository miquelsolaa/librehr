import { validateSpanishId } from "../identity/dni-nie.js";
import { validateIban } from "../identity/iban.js";
import { parseCsv } from "../reports/csv-parse.js";

export interface EmployeeCsvRow {
  firstName: string;
  lastName: string;
  email: string;
  nationalId?: string | undefined;
  iban?: string | undefined;
  jobTitle?: string | undefined;
  /** Contract type of the first employment period; given with jobTitle. */
  employmentType?: string | undefined;
  departmentName?: string | undefined;
  locationName?: string | undefined;
  startDate?: string | undefined;
}

export interface CsvValidationIssue {
  row: number;
  field: string;
  message: string;
}

export interface EmployeeImportValidationResult {
  valid: boolean;
  totalRows: number;
  validRowsCount: number;
  errors: CsvValidationIssue[];
  parsedRows: EmployeeCsvRow[];
}

export interface EmployeeCsvOptions {
  /**
   * Lower-cased, trimmed names of the organization's departments. When
   * given, every row needs a `department` naming one of them: the primary
   * department is required (ORG-007, ADR 0008 decision 13).
   */
  knownDepartmentNames?: ReadonlySet<string> | undefined;
  /**
   * Keys (`departmentNameKey`) of the location names a `location` column may
   * hold. When given, a row naming any other location is an error. A row
   * without a location is valid: the employee gets none.
   */
  knownLocationNames?: ReadonlySet<string> | undefined;
}

/**
 * Key a department or location name is matched by: case and surrounding
 * spaces ignored.
 */
export function departmentNameKey(name: string): string {
  return name.toLowerCase().trim();
}

const MAX_EMPLOYMENT_TYPE_LENGTH = 100;

/** Other spellings of a column, after lower-casing and dropping "_". */
const HEADER_ALIASES: Readonly<Record<string, string>> = {
  taxid: "nationalid",
  hiredate: "startdate",
  departmentname: "department",
  contracttype: "employmenttype",
  locationname: "location",
};

/** A result that refuses the whole file with one issue. */
function fileError(
  row: number,
  field: string,
  message: string,
): EmployeeImportValidationResult {
  return {
    valid: false,
    totalRows: 0,
    validRowsCount: 0,
    errors: [{ row, field, message }],
    parsedRows: [],
  };
}

/** `Job_Title` and `jobTitle` are the same column. */
function headerKey(header: string): string {
  const key = header.trim().toLowerCase().replaceAll("_", "");
  return HEADER_ALIASES[key] ?? key;
}

/**
 * Validates a CSV string of employee records for bulk import (EMP-006).
 * The text is read as RFC 4180 CSV (quoted cells, `,` or `;` separator,
 * optional UTF-8 BOM), as spreadsheet programs save it.
 * Follows atomic validation: never partially applies if any row contains formatting errors.
 * Nothing is invented for an empty cell: a row with a job title must give
 * its contract type (and the reverse), because the two are stored together
 * as the first employment period.
 *
 * @example
 * validateEmployeeCsv("firstName,lastName,email,department\nAna,Puig,ana@x.test,Sales", {
 *   knownDepartmentNames: new Set(["sales"]),
 * }).valid; // => true
 */
export function validateEmployeeCsv(
  csvContent: string,
  options: EmployeeCsvOptions = {},
): EmployeeImportValidationResult {
  const parsed = parseCsv(csvContent);
  // Blank records are skipped; each kept record remembers its row number.
  const records = parsed.rows
    .map((cells, index) => ({
      cells: cells.map((c) => c.trim()),
      row: index + 1,
    }))
    .filter((r) => r.cells.some((c) => c.length > 0));

  if (parsed.unterminatedQuoteRow !== null) {
    return fileError(
      parsed.unterminatedQuoteRow,
      "csv",
      "A quoted cell is never closed",
    );
  }
  if (records.length < 2) {
    return fileError(0, "csv", "CSV file is empty or missing data rows");
  }

  const headers = records[0]!.cells.map(headerKey);

  const fnIdx = headers.indexOf("firstname");
  const lnIdx = headers.indexOf("lastname");
  const emIdx = headers.indexOf("email");
  const nifIdx = headers.indexOf("nationalid");
  const ibanIdx = headers.indexOf("iban");
  const titleIdx = headers.indexOf("jobtitle");
  const typeIdx = headers.indexOf("employmenttype");
  const deptIdx = headers.indexOf("department");
  const locIdx = headers.indexOf("location");
  const startIdx = headers.indexOf("startdate");

  if (fnIdx === -1 || lnIdx === -1 || emIdx === -1) {
    return fileError(
      records[0]!.row,
      "header",
      "CSV header must include 'firstName', 'lastName', and 'email'",
    );
  }

  const errors: CsvValidationIssue[] = [];
  const parsedRows: EmployeeCsvRow[] = [];
  const seenEmails = new Set<string>();

  for (const { cells: cols, row: rowNum } of records.slice(1)) {
    // Extra non-empty cells mean a separator the header does not have,
    // usually an unquoted comma: refuse rather than drop data.
    let used = cols.length;
    while (used > 0 && cols[used - 1] === "") used--;
    if (used > headers.length) {
      errors.push({
        row: rowNum,
        field: "csv",
        message: `Row has more cells than the header (${used} for ${headers.length} columns)`,
      });
      continue;
    }

    const firstName = cols[fnIdx] ?? "";
    const lastName = cols[lnIdx] ?? "";
    const email = cols[emIdx]?.toLowerCase() ?? "";
    const nationalId = nifIdx !== -1 ? cols[nifIdx] : undefined;
    const iban = ibanIdx !== -1 ? cols[ibanIdx] : undefined;
    const jobTitle = titleIdx !== -1 ? cols[titleIdx] : undefined;
    const employmentType = typeIdx !== -1 ? cols[typeIdx] : undefined;
    const departmentName = deptIdx !== -1 ? cols[deptIdx] : undefined;
    const locationName = locIdx !== -1 ? cols[locIdx] : undefined;
    const startDate = startIdx !== -1 ? cols[startIdx] : undefined;

    if (!firstName) {
      errors.push({
        row: rowNum,
        field: "firstName",
        message: "First name is required",
      });
    }
    if (!lastName) {
      errors.push({
        row: rowNum,
        field: "lastName",
        message: "Last name is required",
      });
    }
    if (!email || !email.includes("@")) {
      errors.push({
        row: rowNum,
        field: "email",
        message: "Valid email is required",
      });
    } else if (seenEmails.has(email)) {
      errors.push({
        row: rowNum,
        field: "email",
        message: `Duplicate email in CSV: ${email}`,
      });
    } else {
      seenEmails.add(email);
    }

    if (nationalId && !validateSpanishId(nationalId).valid) {
      errors.push({
        row: rowNum,
        field: "nationalId",
        message: "Invalid Spanish DNI/NIE format or control letter",
      });
    }

    if (iban && !validateIban(iban).valid) {
      errors.push({
        row: rowNum,
        field: "iban",
        message: "Invalid IBAN checksum or format",
      });
    }

    const known = options.knownDepartmentNames;
    if (known && !departmentName) {
      errors.push({
        row: rowNum,
        field: "department",
        message: "A primary department is required",
      });
    } else if (
      known &&
      departmentName &&
      !known.has(departmentNameKey(departmentName))
    ) {
      errors.push({
        row: rowNum,
        field: "department",
        message: "Unknown department",
      });
    }

    if (jobTitle && !employmentType) {
      errors.push({
        row: rowNum,
        field: "employmentType",
        message: "A contract type is required when a job title is given",
      });
    } else if (employmentType && !jobTitle) {
      errors.push({
        row: rowNum,
        field: "jobTitle",
        message: "A job title is required when a contract type is given",
      });
    } else if (
      employmentType &&
      employmentType.length > MAX_EMPLOYMENT_TYPE_LENGTH
    ) {
      errors.push({
        row: rowNum,
        field: "employmentType",
        message: `Contract type must be at most ${MAX_EMPLOYMENT_TYPE_LENGTH} characters`,
      });
    }

    const knownLocations = options.knownLocationNames;
    if (
      knownLocations &&
      locationName &&
      !knownLocations.has(departmentNameKey(locationName))
    ) {
      errors.push({
        row: rowNum,
        field: "location",
        message: "Unknown or ambiguous location",
      });
    }

    if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      errors.push({
        row: rowNum,
        field: "startDate",
        message: "Start date must be YYYY-MM-DD",
      });
    }

    parsedRows.push({
      firstName,
      lastName,
      email,
      nationalId: nationalId || undefined,
      iban: iban || undefined,
      jobTitle: jobTitle || undefined,
      employmentType: employmentType || undefined,
      departmentName: departmentName || undefined,
      locationName: locationName || undefined,
      startDate: startDate || undefined,
    });
  }

  return {
    valid: errors.length === 0,
    totalRows: parsedRows.length,
    validRowsCount: errors.length === 0 ? parsedRows.length : 0,
    errors,
    parsedRows: errors.length === 0 ? parsedRows : [],
  };
}
