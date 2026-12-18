import {
  calculateWorkingDays,
  type WorkingDaysOptions,
  type WorkingDaysResult,
} from "../calendar/working-days.js";

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7] as const;

export interface ChargeableLeaveDaysOptions extends WorkingDaysOptions {
  /**
   * The leave type's `countsWorkingDays` flag (LEA-001). False: every
   * calendar day counts, weekends and holidays included (for example 15
   * calendar days of marriage leave, ET 37.3.a). Defaults to true.
   */
  countsWorkingDays?: boolean | undefined;
}

/**
 * The days a leave request charges to the balance (LEA-001, LEA-003):
 * working days minus location holidays, or every calendar day when the
 * leave type counts calendar days. Half days at either end still count as
 * half. The result has the shape of {@link calculateWorkingDays}; in
 * calendar mode `breakdown.workingDays` lists every day of the range.
 *
 * @example
 * chargeableLeaveDays({
 *   startDate: "2026-06-01", endDate: "2026-06-15", countsWorkingDays: false,
 * }).totalWorkingDays; // => 15
 * chargeableLeaveDays({
 *   startDate: "2026-06-01", endDate: "2026-06-15",
 * }).totalWorkingDays; // => 11
 */
export function chargeableLeaveDays(
  options: ChargeableLeaveDaysOptions,
): WorkingDaysResult {
  const { countsWorkingDays, ...rest } = options;
  if (countsWorkingDays === false) {
    return calculateWorkingDays({
      ...rest,
      holidays: undefined,
      workingDaysOfWeek: EVERY_DAY,
    });
  }
  return calculateWorkingDays(rest);
}
