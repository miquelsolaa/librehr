export type TimeEventType =
  "clock_in" | "clock_out" | "break_start" | "break_end" | "correction";

export type TimeEventSource = "web" | "mobile" | "kiosk" | "manual" | "import";

export interface TimeEvent {
  id: string;
  organizationId: string;
  employeeId: string;
  eventType: TimeEventType;
  occurredAt: string; // ISO 8601 UTC string (e.g. 2026-11-01T08:00:00.000Z)
  recordedAt: string; // ISO 8601 UTC string
  /** Append order in this employee’s chain. Legacy events have no sequence. */
  seq?: number | null;
  source: TimeEventSource;
  actorId: string;
  refEventId?: string;
  reason?: string;
  prevHash: string | null;
  hash: string;
}
