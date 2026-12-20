// Balance rules shared by leave submission and approval (LEA-004, LEA-005).
import type { Context } from "hono";
import { availableForLeaveType, checkLeaveBalance } from "@librehr/core";
import { LeaveRepository, type TenantTx } from "@librehr/db";
import { AppError } from "../errors/index.js";
import { businessToday } from "./business-date.js";

const leaveRepo = new LeaveRepository();

/**
 * Whether a request of `leaveTypeId` may leave the balance below zero: a
 * type the employee has no policy for is never balance-limited, otherwise
 * the policy in force today in the employee's zone decides.
 */
export async function allowsNegativeBalance(
  c: Context,
  tx: TenantTx,
  input: {
    employeeId: string;
    locationId: string | null;
    leaveTypeId: string;
    limitedTypeIds: ReadonlySet<string>;
  },
): Promise<boolean> {
  if (!input.limitedTypeIds.has(input.leaveTypeId)) return true;
  return leaveRepo.policyAllowsNegativeBalance(tx, {
    employeeId: input.employeeId,
    leaveTypeId: input.leaveTypeId,
    onDate: await businessToday(c, tx, input.locationId),
  });
}

/**
 * Re-checks the balance when a request is approved, the moment its usage is
 * booked. The caller holds the per-employee request lock, so no other
 * submission or approval of the same employee changes the ledger
 * meanwhile. Other pending requests are not counted: only booked usage
 * is limited by the entitlement, and the order of approvals is the
 * approver's choice.
 *
 * LEA-004 flags an overdraw rather than forbidding it: the approver may
 * approve anyway with `acknowledged`, and the shortfall is returned so the
 * caller can audit the override.
 *
 * @returns the days the approval leaves the balance short, or null when it
 *   fits (or the type or policy is not limited).
 * @throws AppError 409 `INSUFFICIENT_BALANCE`, with `shortfallDays`, when
 *   the request no longer fits and the approver has not acknowledged it.
 */
export async function checkApprovalBalance(
  c: Context,
  tx: TenantTx,
  input: {
    employeeId: string;
    locationId: string | null;
    leaveTypeId: string;
    workingDays: number;
    acknowledged: boolean;
  },
): Promise<number | null> {
  const limitedTypeIds = await leaveRepo.listPolicyLeaveTypeIds(
    tx,
    input.employeeId,
  );
  if (!limitedTypeIds.has(input.leaveTypeId)) return null;
  const allowNegative = await allowsNegativeBalance(c, tx, {
    ...input,
    limitedTypeIds,
  });
  if (allowNegative) return null;
  const ledger = await leaveRepo.getLedgerEntries(tx, input.employeeId);
  const check = checkLeaveBalance({
    availableDays: availableForLeaveType(
      ledger,
      input.leaveTypeId,
      limitedTypeIds,
    ),
    requiredDays: input.workingDays,
    allowNegativeBalance: false,
  });
  if (check.ok) return null;
  if (input.acknowledged) return check.shortfall;
  throw new AppError({
    status: 409,
    title: "Conflict",
    code: "INSUFFICIENT_BALANCE",
    detail: `Approving this request would leave the balance ${check.shortfall} days short`,
    extensions: { shortfallDays: check.shortfall },
  });
}
