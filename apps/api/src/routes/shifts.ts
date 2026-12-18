import { Hono } from "hono";
import type { Sql } from "postgres";
import {
  AuditRepository,
  ShiftRepository,
  EmployeeRepository,
} from "@librehr/db";
import type { ShiftRouteDeps } from "./shifts-deps.js";
import {
  DEFAULT_TIME_TRACKING_CONFIG,
  type TimeTrackingConfig,
} from "../lib/time-tracking-config.js";
import { registerShiftDefinitionRoutes } from "./shifts-definition-routes.js";
import { registerShiftRosterRoutes } from "./shifts-roster-routes.js";
import { registerShiftSwapRoutes } from "./shifts-swap-routes.js";

export function createShiftRoutes(
  sql: Sql,
  options: {
    workingTimeLimits?: TimeTrackingConfig["workingTimeLimits"] | undefined;
  } = {},
) {
  const router = new Hono();
  const deps: ShiftRouteDeps = {
    sql,
    shiftRepo: new ShiftRepository(),
    employeeRepo: new EmployeeRepository(),
    auditRepo: new AuditRepository(),
    workingTimeLimits:
      options.workingTimeLimits ??
      DEFAULT_TIME_TRACKING_CONFIG.workingTimeLimits,
  };

  registerShiftDefinitionRoutes(router, deps);
  registerShiftRosterRoutes(router, deps);
  registerShiftSwapRoutes(router, deps);

  return router;
}
