export interface EmployeeIdentifier {
  id: string;
  nationalId?: string | undefined;
  email: string;
  firstName: string;
  lastName: string;
}

export interface PayslipMatchResult {
  filename: string;
  matchedEmployeeId: string | null;
  employeeName?: string | undefined;
  periodYearMonth?: string | undefined; // YYYY-MM
  /** "rejected": the file failed size/type validation and is not stored. */
  status: "matched" | "unmatched" | "ambiguous" | "rejected";
  error?: string | undefined;
}

export interface BulkPayslipReport {
  totalFiles: number;
  matchedCount: number;
  unmatchedCount: number;
  matches: PayslipMatchResult[];
}

/**
 * Matches payslip files against employee identifiers (nationalId, email, or exact name)
 * for bulk upload dry-run and processing (DOC-005).
 */
export function matchBulkPayslips(
  filenames: string[],
  employees: EmployeeIdentifier[],
): BulkPayslipReport {
  const matches: PayslipMatchResult[] = [];
  let matchedCount = 0;
  let unmatchedCount = 0;

  for (const filename of filenames) {
    const normalized = filename.toLowerCase();

    // Check for year-month pattern in filename (e.g., 2026-05 or 2026_05 or 202605)
    let periodYearMonth: string | undefined;
    const ymMatch = /(20\d{2})[-_]?(\d{2})/.exec(normalized);
    if (ymMatch?.[1] && ymMatch[2]) {
      periodYearMonth = `${ymMatch[1]}-${ymMatch[2]}`;
    }

    // Match candidate employees
    const candidates = employees.filter((emp) => {
      // 1. Match by national ID (DNI/NIE) if present
      if (emp.nationalId) {
        const cleanNif = emp.nationalId.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (cleanNif.length >= 8 && normalized.includes(cleanNif)) {
          return true;
        }
      }

      // 2. Match by email username (before @)
      const emailUser = emp.email.split("@")[0]?.toLowerCase();
      if (emailUser && emailUser.length > 3 && normalized.includes(emailUser)) {
        return true;
      }

      // 3. Match by lastName_firstName
      const namePattern = `${emp.lastName}_${emp.firstName}`.toLowerCase();
      if (namePattern.length > 5 && normalized.includes(namePattern)) {
        return true;
      }

      return false;
    });

    if (candidates.length === 1 && candidates[0]) {
      const emp = candidates[0];
      matchedCount++;
      matches.push({
        filename,
        matchedEmployeeId: emp.id,
        employeeName: `${emp.firstName} ${emp.lastName}`,
        periodYearMonth,
        status: "matched",
      });
    } else if (candidates.length > 1) {
      unmatchedCount++;
      matches.push({
        filename,
        matchedEmployeeId: null,
        periodYearMonth,
        status: "ambiguous",
        error: `Matched multiple employees (${candidates.length})`,
      });
    } else {
      unmatchedCount++;
      matches.push({
        filename,
        matchedEmployeeId: null,
        periodYearMonth,
        status: "unmatched",
        error: "No matching employee identified",
      });
    }
  }

  return {
    totalFiles: filenames.length,
    matchedCount,
    unmatchedCount,
    matches,
  };
}

/**
 * Marks files that failed upload validation as rejected in a match report,
 * so the dry run shows them and the commit skips them (DOC-005). Rejections
 * are keyed by the file's index in the request; a rejected file counts as
 * unmatched.
 *
 * @example
 * const report = matchBulkPayslips(["a_12345678Z.pdf"], employees);
 * rejectBulkPayslips(report, new Map([[0, "Unsupported file type"]]));
 * // matches[0].status === "rejected", matchedCount === 0
 */
export function rejectBulkPayslips(
  report: BulkPayslipReport,
  rejections: ReadonlyMap<number, string>,
): BulkPayslipReport {
  const matches = report.matches.map((m, i): PayslipMatchResult => {
    const error = rejections.get(i);
    if (error === undefined) return m;
    return {
      filename: m.filename,
      matchedEmployeeId: null,
      periodYearMonth: m.periodYearMonth,
      status: "rejected",
      error,
    };
  });
  const matchedCount = matches.filter((m) => m.status === "matched").length;
  return {
    totalFiles: report.totalFiles,
    matchedCount,
    unmatchedCount: matches.length - matchedCount,
    matches,
  };
}
