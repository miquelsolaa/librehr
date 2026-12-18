/**
 * Balance reservation for leave requests (LEA-004, LEA-005). A pending
 * request has written nothing to the ledger yet, so on its own the ledger
 * would let an employee split an entitlement-sized absence into several
 * requests that each fit. A new request therefore draws only on what the
 * ledger leaves once every pending request of a balance-limited type is
 * treated as already used; approval re-checks against the ledger alone,
 * because that is the moment usage is booked.
 *
 * Sums are kept in integer cents of a day, like the ledger (numeric(5,2)).
 */
import {
  availableForLeaveType,
  type TypedLedgerAmount,
} from "./balance-by-type.js";

export interface ReservingRequest {
  id: string;
  leaveTypeId: string;
  status: string;
  /** Working days of the request, half days as 0.5. */
  workingDays: number;
}

const cents = (amount: number) => Math.round(amount * 100);
const days = (c: number) => c / 100;

/**
 * Days a new request of `leaveTypeId` may draw on once the employee's
 * pending requests of balance-limited types are set aside. Pending requests
 * of other limited types reserve their share of the legacy unassigned pool
 * too, exactly as approved usage would. `excludeRequestId` leaves one
 * request out (the one being re-checked).
 *
 * @example
 * // 22 vacation days, a pending 15-day vacation request:
 * availableAfterPending(
 *   [{ leaveTypeId: "vac", entryType: "accrual", amount: 22 }],
 *   [{ id: "r1", leaveTypeId: "vac", status: "pending", workingDays: 15 }],
 *   "vac",
 *   new Set(["vac"]),
 * ); // => 7
 */
export function availableAfterPending(
  entries: readonly TypedLedgerAmount[],
  requests: readonly ReservingRequest[],
  leaveTypeId: string,
  limitedTypeIds: ReadonlySet<string>,
  excludeRequestId?: string,
): number {
  const reserved: TypedLedgerAmount[] = requests
    .filter(
      (r) =>
        r.status === "pending" &&
        r.id !== excludeRequestId &&
        limitedTypeIds.has(r.leaveTypeId),
    )
    .map((r) => ({
      leaveTypeId: r.leaveTypeId,
      entryType: "usage",
      amount: -Math.abs(r.workingDays),
    }));
  return availableForLeaveType(
    [...entries, ...reserved],
    leaveTypeId,
    limitedTypeIds,
  );
}

export type BalanceCheck =
  | { ok: true; remainingAfter: number }
  | { ok: false; remainingAfter: number; shortfall: number };

/**
 * Whether `requiredDays` fit in `availableDays`. A request that would leave
 * the balance below zero is refused unless `allowNegativeBalance` (a policy
 * that lets employees borrow against future accrual, or a leave type that
 * is not balance-limited).
 *
 * @example
 * checkLeaveBalance({ availableDays: 7, requiredDays: 10, allowNegativeBalance: false });
 * // => { ok: false, remainingAfter: -3, shortfall: 3 }
 * checkLeaveBalance({ availableDays: 1.5, requiredDays: 3, allowNegativeBalance: true });
 * // => { ok: true, remainingAfter: -1.5 }
 */
export function checkLeaveBalance(input: {
  availableDays: number;
  requiredDays: number;
  allowNegativeBalance: boolean;
}): BalanceCheck {
  const after =
    cents(input.availableDays) - cents(Math.abs(input.requiredDays));
  if (after >= 0 || input.allowNegativeBalance) {
    return { ok: true, remainingAfter: days(after) };
  }
  return { ok: false, remainingAfter: days(after), shortfall: days(-after) };
}
