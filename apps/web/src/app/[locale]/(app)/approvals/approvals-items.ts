// Item model and small predicates for the approvals page, split out so the
// page component only holds state and wiring.
import type {
  PendingLeaveApproval,
  TimeCorrectionItem,
} from "@librehr/contracts";
import { problemOf, statusOf } from "@/lib/problem";

export type Item =
  | { kind: "leave"; item: PendingLeaveApproval }
  | { kind: "correction"; item: TimeCorrectionItem };

/** LEA-004: approving would overdraw a balance that may not go negative. */
export const isInsufficientBalance = (error: unknown) =>
  problemOf(error)?.code === "INSUFFICIENT_BALANCE";

/** TIM-003: the correction's time is in the future; reject it instead. */
export const isCorrectionInFuture = (error: unknown) =>
  problemOf(error)?.code === "CORRECTION_IN_FUTURE";

/**
 * 403 / 404 / 409: decided elsewhere or no longer ours to decide. A refusal
 * for lack of balance is not: the request is still pending.
 */
export const isGone = (error: unknown) => {
  if (isInsufficientBalance(error)) return false;
  const status = statusOf(error);
  return status === 403 || status === 404 || status === 409;
};

/** LEA-004: the caller's own leave, offered because nobody else can decide it. */
export const isSelfApproval = (entry: Item) =>
  entry.kind === "leave" && entry.item.selfApproval;

export const actionId = (id: string) => `approval-${id}`;
export const CONTENT_ID = "approvals-content";
