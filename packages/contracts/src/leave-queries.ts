import { z } from "zod";
import { optionalFilter } from "./common.js";
import { LeaveRequestStatusSchema } from "./leave.js";

// Query strings of the leave and calendar read endpoints.

export const LeaveBalanceQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type LeaveBalanceQuery = z.infer<typeof LeaveBalanceQuerySchema>;

/** Most leave requests one `GET /leave/requests` call returns. */
export const LEAVE_REQUESTS_MAX_PAGE_SIZE = 100;

export const ListLeaveRequestsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
  /**
   * "true" lists only the caller's own requests, whatever their role, so an
   * admin's or manager's own list never shows other people's requests.
   */
  mine: optionalFilter(
    z.enum(["true", "false"]).transform((v) => v === "true"),
  ),
  status: optionalFilter(LeaveRequestStatusSchema),
  year: optionalFilter(z.coerce.number().int().min(2000).max(2100)),
  /** 1-based page, newest start date first. Defaults to the first. */
  page: optionalFilter(z.coerce.number().int().min(1)),
  /** Requests per page, at most and by default 100. */
  pageSize: optionalFilter(
    z.coerce.number().int().min(1).max(LEAVE_REQUESTS_MAX_PAGE_SIZE),
  ),
});
export type ListLeaveRequestsQuery = z.infer<
  typeof ListLeaveRequestsQuerySchema
>;

export const ListBlackoutPeriodsQuerySchema = z.object({
  departmentId: optionalFilter(z.guid()),
});
export type ListBlackoutPeriodsQuery = z.infer<
  typeof ListBlackoutPeriodsQuerySchema
>;

export const ListDelegationsQuerySchema = z.object({
  employeeId: optionalFilter(z.guid()),
});
export type ListDelegationsQuery = z.infer<typeof ListDelegationsQuerySchema>;

export const ListHolidaysQuerySchema = z.object({
  locationId: z.guid(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});
export type ListHolidaysQuery = z.infer<typeof ListHolidaysQuerySchema>;

export const TeamAbsencesQuerySchema = z.object({
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /**
   * ORG-007: absences of people whose primary department is this one, or
   * whose secondary membership in it overlaps the absence.
   */
  departmentId: z.guid().optional(),
  /** ORG-007: absences of members of this group, as above. */
  groupId: z.guid().optional(),
});
export type TeamAbsencesQuery = z.infer<typeof TeamAbsencesQuerySchema>;
