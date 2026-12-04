export interface EmployeeSnapshot {
  id: string;
  hireDate: string; // YYYY-MM-DD
  terminationDate?: string | null | undefined; // YYYY-MM-DD
  departmentId?: string | null | undefined;
}

export interface HeadcountMetrics {
  startingHeadcount: number;
  endingHeadcount: number;
  joinersCount: number;
  leaversCount: number;
  netChange: number;
  turnoverRatePercent: number;
}

/**
 * Calculates headcount metrics over a specified date range (RPT-001).
 * Follows standard HR turnover formulas:
 * turnoverRate = (leavers / averageHeadcount) * 100
 */
export function calculateHeadcountMetrics(
  employees: EmployeeSnapshot[],
  startDateStr: string, // YYYY-MM-DD
  endDateStr: string, // YYYY-MM-DD
): HeadcountMetrics {
  let startingHeadcount = 0;
  let endingHeadcount = 0;
  let joinersCount = 0;
  let leaversCount = 0;

  for (const emp of employees) {
    const terminationDate = emp.terminationDate ?? null;

    // Was active at the start moment
    const activeAtStart =
      emp.hireDate < startDateStr &&
      (!terminationDate || terminationDate >= startDateStr);
    if (activeAtStart) {
      startingHeadcount++;
    }

    // Closing headcount excludes departures effective on the last day.
    const activeAtEnd =
      emp.hireDate <= endDateStr &&
      (!terminationDate || terminationDate > endDateStr);
    if (activeAtEnd) {
      endingHeadcount++;
    }

    // Joined during the period
    if (emp.hireDate >= startDateStr && emp.hireDate <= endDateStr) {
      joinersCount++;
    }

    // Left during the period
    if (
      terminationDate &&
      terminationDate >= startDateStr &&
      terminationDate <= endDateStr
    ) {
      leaversCount++;
    }
  }

  const averageHeadcount = (startingHeadcount + endingHeadcount) / 2;
  const turnoverRatePercent =
    averageHeadcount > 0
      ? Math.round((leaversCount / averageHeadcount) * 10000) / 100
      : 0;

  return {
    startingHeadcount,
    endingHeadcount,
    joinersCount,
    leaversCount,
    netChange: endingHeadcount - startingHeadcount,
    turnoverRatePercent,
  };
}
