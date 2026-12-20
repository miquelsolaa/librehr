// LEA-009: the iCalendar (RFC 5545) absence feed, shared by the signed-in
// download and the secret subscription URL.
import type { Context } from "hono";
import { addDays, generateIcsCalendar } from "@librehr/core";
import { LeaveRepository, type TenantTx } from "@librehr/db";
import { businessToday } from "./business-date.js";
import { canSeeLeaveType } from "../policies/calendar-visibility.js";

const leaveRepo = new LeaveRepository();

/**
 * Absences from 30 days ago to 90 days ahead, for everyone the absence
 * calendar shows. With `coarse`, every absence reads "Away": a subscription
 * URL is synced by third-party calendar services, so it never carries the
 * leave type (special-category data such as sick leave). Without it, the
 * type is masked per viewer as on the calendar page.
 */
export async function buildAbsenceFeed(
  c: Context,
  tx: TenantTx,
  viewer: { id: string; role: string },
  options: { coarse: boolean },
): Promise<string> {
  const today = await businessToday(c, tx);
  const absences = await leaveRepo.getTeamAbsences(tx, {
    startDate: addDays(today, -30),
    endDate: addDays(today, 90),
  });
  const events = absences.map((a) => ({
    uid: `absence-${a.requestId}`,
    summary: `${a.employeeName} - ${
      !options.coarse && canSeeLeaveType(viewer, a) ? a.leaveTypeName : "Away"
    }`,
    startDateStr: a.startDate,
    endDateStr: a.endDate,
  }));
  return generateIcsCalendar("LibreHR Calendar Feed", events);
}

/** The feed as an iCalendar response. */
export function icsResponse(body: string, filename: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // The feed changes as requests are decided; never serve a stale copy.
      "Cache-Control": "private, no-store",
    },
  });
}
