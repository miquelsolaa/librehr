import type { AuthUser } from "@librehr/contracts";
import { ForbiddenError } from "../errors/index.js";
import { permissionScope, roleContext } from "./can.js";

/**
 * The absence calendar shows names and absence dates of the whole
 * organization (leave types masked per viewer), so it is for roles that
 * read leave at some scope. The external auditor role holds none. The
 * calendar page, the feed download and the subscription URL share it.
 */
export function assertReadsAbsenceCalendar(
  user: Pick<AuthUser, "id" | "organizationId" | "role">,
): void {
  if (!permissionScope(roleContext(user), "leave.request.read")) {
    throw new ForbiddenError({
      detail: "You do not have permission to view the absence calendar",
    });
  }
}

/** Return whether a calendar viewer may see the specific leave type. */
export function canSeeLeaveType(
  viewer: { id: string; role: string },
  absence: { employeeUserId: string | null; managerUserId: string | null },
): boolean {
  return (
    viewer.role === "admin" ||
    (absence.employeeUserId !== null && absence.employeeUserId === viewer.id) ||
    (viewer.role === "manager" &&
      absence.managerUserId !== null &&
      absence.managerUserId === viewer.id)
  );
}
