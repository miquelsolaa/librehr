import {
  calculateHeadcountMetrics,
  type EmployeeSnapshot,
  type HeadcountMetrics,
} from "./analytics.js";

export const LEAVER_GROUPS = [
  "voluntary",
  "involuntary",
  "end_of_contract",
  "retirement",
  "other",
] as const;
export type LeaverGroup = (typeof LEAVER_GROUPS)[number];

const GROUP_BY_REASON: Readonly<Record<string, LeaverGroup>> = {
  voluntary_resignation: "voluntary",
  dismissal_disciplinary: "involuntary",
  dismissal_objective: "involuntary",
  contract_expiry: "end_of_contract",
  retirement: "retirement",
};

/**
 * The turnover group of a termination reason (EMP-004); unknown or missing
 * reasons count as `other`.
 *
 * @example
 * leaverGroup("dismissal_objective"); // => "involuntary"
 * leaverGroup(null); // => "other"
 */
export function leaverGroup(reason: string | null | undefined): LeaverGroup {
  return (reason && GROUP_BY_REASON[reason]) || "other";
}

export interface TurnoverSnapshot extends EmployeeSnapshot {
  terminationReason?: string | null | undefined;
}

export interface TurnoverSummary extends HeadcountMetrics {
  leaversByGroup: Record<LeaverGroup, number>;
  /** Voluntary leavers over the average headcount, as a percentage. */
  voluntaryTurnoverRatePercent: number;
}

/**
 * Headcount metrics (joiners, leavers, turnover rate over the average of the
 * opening and closing headcount) plus the leavers split by termination
 * reason group (RPT-001). The groups always add up to `leaversCount`.
 *
 * @example
 * summarizeTurnover(
 *   [{ id: "a", hireDate: "2025-01-01", terminationDate: "2026-02-10", terminationReason: "voluntary_resignation" }],
 *   "2026-01-01",
 *   "2026-12-31",
 * ).leaversByGroup.voluntary; // => 1
 */
export function summarizeTurnover(
  employees: readonly TurnoverSnapshot[],
  startDate: string,
  endDate: string,
): TurnoverSummary {
  const metrics = calculateHeadcountMetrics([...employees], startDate, endDate);
  const leaversByGroup: Record<LeaverGroup, number> = {
    voluntary: 0,
    involuntary: 0,
    end_of_contract: 0,
    retirement: 0,
    other: 0,
  };
  for (const employee of employees) {
    const end = employee.terminationDate;
    if (end && end >= startDate && end <= endDate)
      leaversByGroup[leaverGroup(employee.terminationReason)] += 1;
  }
  const average = (metrics.startingHeadcount + metrics.endingHeadcount) / 2;
  return {
    ...metrics,
    leaversByGroup,
    voluntaryTurnoverRatePercent:
      average > 0
        ? Math.round((leaversByGroup.voluntary / average) * 10000) / 100
        : 0,
  };
}
