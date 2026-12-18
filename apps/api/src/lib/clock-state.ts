import {
  CLOCK_STATUS_AFTER,
  currentClockStatus,
  isClockTransitionAllowed,
  type ClockAction,
  type ClockStatus,
  type TimeEvent,
} from "@librehr/core";
import { TimeRepository, type TenantTx, type TimeEventRow } from "@librehr/db";
import { InvalidClockTransitionError } from "../errors/index.js";

const timeRepo = new TimeRepository();

/**
 * How far before the latest stored punch events are read to find the
 * current status. Only the latest effective event decides it; the margin
 * covers a correction that moved the latest punch earlier.
 */
const LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** A stored event as core's time logic expects it. */
export function toCoreTimeEvent(row: TimeEventRow): TimeEvent {
  return {
    id: row.id,
    organizationId: row.organizationId,
    employeeId: row.employeeId,
    eventType: row.eventType as TimeEvent["eventType"],
    occurredAt: row.occurredAt.toISOString(),
    recordedAt: row.recordedAt.toISOString(),
    seq: row.seq,
    source: row.source as TimeEvent["source"],
    actorId: row.actorId,
    ...(row.refEventId ? { refEventId: row.refEventId } : {}),
    prevHash: row.prevHash,
    hash: row.hash,
  };
}

export interface ClockState {
  status: ClockStatus;
  /** The stored event that decides the status, with its effective type. */
  lastEvent: TimeEventRow | null;
}

/**
 * The employee's current clock status (TIM-001) from their latest effective
 * punch, TIM-003 corrections applied, so the status shown to the employee
 * and the transition check of the clock routes always agree.
 */
export async function loadClockState(
  tx: TenantTx,
  employeeId: string,
): Promise<ClockState> {
  const latest = await timeRepo.getLatestEvent(tx, employeeId);
  if (!latest) return { status: "clocked_out", lastEvent: null };
  const at = latest.occurredAt.getTime();
  const rows = await timeRepo.getEventsForPeriod(
    tx,
    employeeId,
    new Date(at - LOOKBACK_MS).toISOString(),
    new Date(at + 1).toISOString(),
  );
  let effective: ReturnType<typeof currentClockStatus>;
  try {
    effective = currentClockStatus(rows.map(toCoreTimeEvent));
  } catch {
    // A correction chain that cannot be resolved (legacy rows; the timesheet
    // reports those) must not stop the employee from clocking: fall back to
    // the latest stored punch, as before corrections were applied here.
    const type = latest.eventType as TimeEvent["eventType"];
    effective = {
      status: type === "correction" ? "clocked_out" : CLOCK_STATUS_AFTER[type],
      lastEvent: toCoreTimeEvent(latest),
    };
  }
  const { status, lastEvent } = effective;
  const row = lastEvent ? rows.find((r) => r.id === lastEvent.id) : undefined;
  return {
    status,
    lastEvent:
      row && lastEvent ? { ...row, eventType: lastEvent.eventType } : null,
  };
}

/**
 * Refuses a punch that is invalid for the employee's current status with a
 * 409 problem (`INVALID_CLOCK_TRANSITION`). Call it with the employee's
 * chain locked (`TimeRepository.lockEmployeeChain`), in the transaction that
 * appends the punch, so two devices cannot both pass the check.
 */
export async function assertClockTransition(
  tx: TenantTx,
  employeeId: string,
  action: ClockAction,
): Promise<void> {
  const { status } = await loadClockState(tx, employeeId);
  if (!isClockTransitionAllowed(status, action)) {
    throw new InvalidClockTransitionError(status, action);
  }
}
