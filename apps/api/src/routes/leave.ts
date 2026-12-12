import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  LeaveRepository,
  HolidayRepository,
  EmployeeRepository,
  NotificationRepository,
  AuditRepository,
  DepartmentRepository,
} from "@librehr/db";
import type { MailPort } from "../ports/mail.js";
import { registerLeaveAdjustRoute } from "./leave/adjust.js";
import { registerLeaveBlackoutRoutes } from "./leave/blackouts.js";
import { registerLeaveCancelRoute } from "./leave/cancel.js";
import { registerLeaveDecideRoute } from "./leave/decide.js";
import { registerLeaveDelegationRoutes } from "./leave/delegations.js";
import { registerLeaveRequestRoutes } from "./leave/requests.js";
import type { LeaveRouteDeps } from "./leave/shared.js";
import { registerLeaveTypesAndBalanceRoutes } from "./leave/types-balance.js";

export function createLeaveRoutes(
  sql: Sql,
  mailPort?: MailPort,
  options: { appUrl?: string | undefined } = {},
) {
  const router = new Hono();
  const deps: LeaveRouteDeps = {
    sql,
    mailPort,
    options,
    leaveRepo: new LeaveRepository(),
    holidayRepo: new HolidayRepository(),
    employeeRepo: new EmployeeRepository(),
    notificationRepo: new NotificationRepository(),
    auditRepo: new AuditRepository(),
    departmentRepo: new DepartmentRepository(),
  };

  // Registration order is part of the contract (middleware and route-order
  // fixtures): keep it identical to the original single-file order.
  registerLeaveTypesAndBalanceRoutes(router, deps);
  registerLeaveRequestRoutes(router, deps);
  registerLeaveDecideRoute(router, deps);
  registerLeaveCancelRoute(router, deps);
  registerLeaveAdjustRoute(router, deps);
  registerLeaveBlackoutRoutes(router, deps);
  registerLeaveDelegationRoutes(router, deps);

  return router;
}
