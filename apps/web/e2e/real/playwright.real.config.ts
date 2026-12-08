import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import {
  API_PORT,
  API_URL,
  DATABASE_MIGRATION_URL,
  DATABASE_URL,
  SETUP_TOKEN,
  SMTP_PORT,
  WEB_PORT,
  WEB_URL,
} from "./real-env";

const isCI = !!process.env["CI"];
const desktopChrome = {
  ...devices["Desktop Chrome"],
  viewport: { width: 1280, height: 800 },
};

/**
 * Real-API suite: the built web app and the API run against a real Postgres
 * and Mailpit (`pnpm infra:up`), with nothing mocked. One worker and no
 * retries: the specs share one database, and the setup wizard cannot run
 * twice, so a retry would fail for the wrong reason.
 */
export default defineConfig({
  testDir: "./",
  testMatch: "**/*.spec.ts",
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: isCI,
  reporter: "list",
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
  },
  // The setup wizard must run on the empty database before anything else
  // creates an organization, so the journey depends on the setup project.
  projects: [
    {
      name: "setup",
      testMatch: "setup-sign-in.spec.ts",
      use: desktopChrome,
    },
    {
      name: "journey",
      testMatch: "core-journey.spec.ts",
      dependencies: ["setup"],
      use: desktopChrome,
    },
    {
      // ADM-002 and ADM-003 run last: the export must include the journey's rows.
      name: "admin-features",
      testMatch: "admin-features.spec.ts",
      dependencies: ["journey"],
      use: desktopChrome,
    },
  ],
  webServer: [
    {
      // As in the API image: the workspace packages are TypeScript sources.
      command: "pnpm --filter @librehr/api start",
      url: `${API_URL}/readyz`,
      reuseExistingServer: false,
      timeout: 120 * 1000,
      stdout: "pipe",
      env: {
        NODE_ENV: "test",
        PORT: API_PORT,
        APP_URL: WEB_URL,
        BETTER_AUTH_URL: API_URL,
        DATABASE_URL,
        DATABASE_MIGRATION_URL,
        SETUP_TOKEN,
        SMTP_HOST: "127.0.0.1",
        SMTP_PORT,
        STORAGE_LOCAL_DIR: path.join(os.tmpdir(), "librehr-e2e-real-storage"),
        LOG_LEVEL: "warn",
      },
    },
    {
      command: `pnpm exec next start --port ${WEB_PORT}`,
      cwd: "../..",
      url: WEB_URL,
      env: { INTERNAL_API_URL: API_URL },
      reuseExistingServer: false,
      timeout: 120 * 1000,
    },
  ],
});
