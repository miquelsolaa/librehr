import {
  WEBHOOK_SUBSCRIBABLE_EVENTS,
  type WebhookSubscribableEvent,
} from "@librehr/contracts";

// Message key (in the `webhooks` namespace) of each subscribable event's
// label. Typed against the contracts list, so a new event without a label
// fails the typecheck.
export const WEBHOOK_EVENT_LABEL_KEYS = {
  "employee.created": "eventLabels.employeeCreated",
  "employee.updated": "eventLabels.employeeUpdated",
  "employee.terminated": "eventLabels.employeeTerminated",
  "leave.requested": "eventLabels.leaveRequested",
  "leave.approved": "eventLabels.leaveApproved",
  "leave.rejected": "eventLabels.leaveRejected",
  "leave.cancelled": "eventLabels.leaveCancelled",
  "time.clocked": "eventLabels.timeClocked",
  "document.uploaded": "eventLabels.documentUploaded",
} as const satisfies Record<WebhookSubscribableEvent, string>;

/** Narrows a stored event name to one the UI has a label for. */
export function isLabelledWebhookEvent(
  event: string,
): event is WebhookSubscribableEvent {
  return (WEBHOOK_SUBSCRIBABLE_EVENTS as readonly string[]).includes(event);
}
