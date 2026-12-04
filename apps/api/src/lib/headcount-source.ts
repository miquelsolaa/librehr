import type { TurnoverSnapshot } from "@librehr/core";
import { ReportRepository, type TenantTx } from "@librehr/db";
import { AppError } from "../errors/index.js";

/**
 * Hire and termination dates of every employee of the tenant (RPT-001).
 * Throws 409 REPORT_DATA_INCOMPLETE unless each employee has exactly one
 * employment with consistent dates: headcount and turnover would otherwise
 * be wrong without saying so.
 */
export async function loadHeadcountSnapshots(
  tx: TenantTx,
): Promise<TurnoverSnapshot[]> {
  const rows = await new ReportRepository().getHeadcountSource(tx);
  const incomplete = rows.some(
    (row) =>
      row.employmentCount !== 1 ||
      !row.startDate ||
      (row.endDate && row.endDate < row.startDate) ||
      (row.terminationDate && row.terminationDate < row.startDate) ||
      (row.status === "terminated" && !row.terminationDate) ||
      (row.endDate &&
        row.terminationDate &&
        row.endDate !== row.terminationDate),
  );
  if (incomplete)
    throw new AppError({
      status: 409,
      title: "Report unavailable",
      code: "REPORT_DATA_INCOMPLETE",
      detail: "Complete and consistent employment dates are required",
    });
  return rows.map((row) => ({
    id: row.id,
    hireDate: row.startDate!,
    terminationDate: row.endDate ?? row.terminationDate,
    terminationReason: row.terminationReason,
  }));
}
