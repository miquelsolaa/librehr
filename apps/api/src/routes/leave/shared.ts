// Dependencies and helpers shared by the leave route modules.
import type { Sql } from "postgres";
import type {
  AuditRepository,
  DepartmentRepository,
  EmployeeRepository,
  HolidayRepository,
  LeaveRepository,
  NotificationRepository,
} from "@librehr/db";
import { ForbiddenError } from "../../errors/index.js";
import type { MailPort } from "../../ports/mail.js";

/** Everything the leave route registrars need, built once by the factory. */
export interface LeaveRouteDeps {
  sql: Sql;
  mailPort: MailPort | undefined;
  options: { appUrl?: string | undefined };
  leaveRepo: LeaveRepository;
  holidayRepo: HolidayRepository;
  employeeRepo: EmployeeRepository;
  notificationRepo: NotificationRepository;
  auditRepo: AuditRepository;
  departmentRepo: DepartmentRepository;
}

export const blackoutForbidden = () =>
  new ForbiddenError({
    detail: "You cannot manage blackout periods for this scope",
  });
