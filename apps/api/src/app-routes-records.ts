// Records routes: documents, checklists, imports, DSR, reports, tokens,
// settings, webhooks and shifts (split from app.ts; mount order is load-bearing).
import { LocalStorageAdapter } from "./adapters/storage-local.js";
import { NoopMalwareScanner } from "./adapters/malware-scanner-noop.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createDocumentVersionRoutes } from "./routes/document-versions.js";
import { createChecklistRoutes } from "./routes/checklists.js";
import { createEmployeeImportRoutes } from "./routes/employee-import.js";
import { createDsrRoutes } from "./routes/dsr.js";
import { createReportRoutes } from "./routes/reports.js";
import { createTokenRoutes } from "./routes/tokens.js";
import { createCustomFieldRoutes } from "./routes/custom-fields.js";
import { createRetentionSettingsRoutes } from "./routes/settings-retention.js";
import { createWorkingTimeSettingsRoutes } from "./routes/settings-working-time.js";
import { createSettingsSecurityRoutes } from "./routes/settings-security.js";
import { createAuditorAccessRoutes } from "./routes/auditor-access.js";
import { createWebhookRoutes } from "./routes/webhooks.js";
import { createShiftRoutes } from "./routes/shifts.js";
import type { Hono } from "hono";
import type { AppContext } from "./app-context.js";

export function mountRecordRoutes(app: Hono, ctx: AppContext): void {
  const { deps, config, limited, limits } = ctx;
  // M4 & M5 Modules
  const storagePort = deps.storagePort ?? new LocalStorageAdapter();
  const documentOptions = {
    ...limited,
    rateLimits: limits.documents,
    malwareScanner: deps.malwareScanner ?? new NoopMalwareScanner(),
    mailPort: deps.mailPort,
    appUrl: config.appUrl,
  };
  app.route(
    "/v1",
    createDocumentRoutes(deps.sql, storagePort, documentOptions),
  );
  app.route(
    "/v1",
    createDocumentVersionRoutes(deps.sql, storagePort, documentOptions),
  );
  app.route("/v1", createChecklistRoutes(deps.sql));
  app.route(
    "/v1",
    createEmployeeImportRoutes(deps.sql, {
      ...limited,
      rateLimit: limits.employeeImport,
    }),
  );
  app.route(
    "/v1",
    createDsrRoutes(deps.sql, { ...limited, rateLimit: limits.dsrExport }),
  );
  app.route(
    "/v1",
    createReportRoutes(deps.sql, {
      ...limited,
      rateLimit: limits.reportExport,
      minGroupSize: deps.reportMinGroupSize,
    }),
  );
  app.route("/v1", createTokenRoutes(deps.sql));
  app.route("/v1", createCustomFieldRoutes(deps.sql));
  app.route("/v1", createRetentionSettingsRoutes(deps.sql));
  app.route("/v1", createWorkingTimeSettingsRoutes(deps.sql));
  app.route("/v1", createSettingsSecurityRoutes(deps.sql));
  app.route("/v1", createAuditorAccessRoutes(deps.sql));
  app.route("/v1", createAuditorAccessRoutes(deps.sql, "kiosk"));
  app.route(
    "/v1",
    createWebhookRoutes(
      deps.sql,
      {
        allowPrivate: config.webhooksAllowPrivate,
        resolve: config.resolveHost,
      },
      { ...limited, testRateLimit: limits.webhookTest },
      config.sendWebhook,
    ),
  );
  app.route("/v1", createShiftRoutes(deps.sql));
}
