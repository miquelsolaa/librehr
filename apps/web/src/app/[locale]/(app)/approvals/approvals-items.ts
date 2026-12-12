// Item model and small predicates for the approvals page, split out so the
// page component only holds state and wiring.
import type {
  PendingLeaveApproval,
  TimeCorrectionItem,
} from "@librehr/contracts";
import { statusOf } from "@/lib/problem";

export type Item =
  | { kind: "leave"; item: PendingLeaveApproval }
  | { kind: "correction"; item: TimeCorrectionItem };

/** 403 / 404 / 409: decided elsewhere or no longer ours to decide. */
export const isGone = (error: unknown) => {
  const status = statusOf(error);
  return status === 403 || status === 404 || status === 409;
};

/** LEA-004: the caller's own leave, offered because nobody else can decide it. */
export const isSelfApproval = (entry: Item) =>
  entry.kind === "leave" && entry.item.selfApproval;

export const actionId = (id: string) => `approval-${id}`;
export const CONTENT_ID = "approvals-content";
