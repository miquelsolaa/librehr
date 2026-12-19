// Work routes: audit, leave, approvals, calendar, notifications, time and
// schedules (split from app.ts; mount order is load-bearing).
import { createAuditRoutes } from "./routes/audit.js";
import { createLeaveRoutes } from "./routes/leave.js";
import { createLeavePolicyRoutes } from "./routes/leave-policies.js";
import { createCalendarRoutes } from "./routes/calendar.js";
import { createCalendarSubscriptionRoutes } from "./routes/calendar-subscription.js";
import { createNotificationRoutes } from "./routes/notifications.js";
import { createTimeRoutes } from "./routes/time.js";
import { createTimeDayEventRoutes } from "./routes/time-day-events.js";
import { createTimeExportRoutes } from "./routes/time-export.js";
import { createTimeExportEmployeesRoutes } from "./routes/time-export-employees.js";
import { createTimeExportJobRoutes } from "./routes/time-export-jobs.js";
import { createTimeCorrectionRoutes } from "./routes/time-corrections.js";
import { createTimeClosureRoutes } from "./routes/time-closures.js";
import { createApprovalRoutes } from "./routes/approvals.js";
import { createTimeKioskRoutes } from "./routes/time-kiosk.js";
import { createScheduleRoutes } from "./routes/schedules.js";
import type { Hono } from "hono";
import type { AppContext } from "./app-context.js";

export function mountWorkRoutes(app: Hono, ctx: AppContext): void {
  const {
    deps,
    config,
    limited,
    limits,
    rateLimitStore,
    signTimeEvent,
    timeChainKey,
    timeTracking,
  } = ctx;
  app.route(
    "/v1",
    createAuditRoutes(deps.sql, {
      ...limited,
      exportRateLimit: limits.reportExport,
    }),
  );
  app.route(
    "/v1",
    createLeaveRoutes(deps.sql, deps.mailPort, { appUrl: config.appUrl }),
  );
  app.route("/v1", createLeavePolicyRoutes(deps.sql));
  app.route("/v1", createApprovalRoutes(deps.sql));
  app.route("/v1", createCalendarRoutes(deps.sql));
  app.route("/v1", createCalendarSubscriptionRoutes(deps.sql));
  app.route("/v1", createNotificationRoutes(deps.sql));
  app.route(
    "/v1",
    createTimeRoutes(deps.sql, { sign: signTimeEvent, config: timeTracking }),
  );
  app.route("/v1", createTimeDayEventRoutes(deps.sql));
  app.route(
    "/v1",
    createTimeExportRoutes(deps.sql, {
      rateLimitStore,
      timeChainKey,
      trustProxy: deps.trustProxy,
      maxEmployeeDays: deps.timeExport?.maxEmployeeDays,
      asyncMaxEmployeeDays: deps.timeExport?.asyncMaxEmployeeDays,
      rateLimit: deps.timeExport?.rateLimit,
    }),
  );
  app.route(
    "/v1",
    createTimeExportJobRoutes(deps.sql, {
      rateLimitStore,
      trustProxy: deps.trustProxy,
      asyncMaxEmployeeDays: deps.timeExport?.asyncMaxEmployeeDays,
      rateLimit: deps.timeExport?.jobsRateLimit,
    }),
  );
  app.route(
    "/v1",
    createTimeExportEmployeesRoutes(deps.sql, {
      rateLimitStore,
      trustProxy: deps.trustProxy,
      rateLimit: deps.timeExport?.pickerRateLimit,
    }),
  );
  app.route(
    "/v1",
    createTimeKioskRoutes(deps.sql, {
      rateLimitStore,
      sign: signTimeEvent,
      config: timeTracking,
      trustProxy: deps.trustProxy,
    }),
  );
  app.route(
    "/v1",
    createTimeCorrectionRoutes(deps.sql, {
      sign: signTimeEvent,
      mailPort: deps.mailPort,
      appUrl: config.appUrl,
      config: timeTracking,
    }),
  );
  app.route("/v1", createTimeClosureRoutes(deps.sql));
  app.route("/v1", createScheduleRoutes(deps.sql));
}
