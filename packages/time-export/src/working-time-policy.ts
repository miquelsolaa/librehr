// TIM-005: the organization's working-time policy, read by every check that
// warns about rest or maximum hours (roster changes, timesheet, month close,
// TIM-006 export). Here, not in apps/api, so the worker reads it the same way.
import {
  STATUTORY_WORKING_TIME_POLICY,
  type WorkingTimePolicy,
} from "@librehr/core";
import {
  WorkingTimePolicyRepository,
  type TenantTx,
  type WorkingTimePolicyRow,
} from "@librehr/db";

const policies = new WorkingTimePolicyRepository();

export function toWorkingTimePolicy(
  row: WorkingTimePolicyRow,
): WorkingTimePolicy {
  return {
    minimumDailyRestHours: row.minimumDailyRestHours,
    maximumDailyHours: row.maximumDailyHours,
    maximumWeeklyHours: row.maximumWeeklyHours,
    // A CHECK constraint allows only these two values.
    weeklyHoursAveraging:
      row.weeklyHoursAveraging === "annual" ? "annual" : "iso_week",
  };
}

/** The stored policy of the tenant of `tx`, else the statutory defaults. */
export async function loadWorkingTimePolicy(
  tx: TenantTx,
): Promise<WorkingTimePolicy> {
  const row = await policies.get(tx);
  return row ? toWorkingTimePolicy(row) : STATUTORY_WORKING_TIME_POLICY;
}
