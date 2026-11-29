/**
 * Settings shared by the real-API e2e config, its global setup and its specs.
 * Defaults match `pnpm infra:up` and the development defaults in
 * apps/api/src/env.ts; every value can be overridden so the suite can run
 * against a throwaway database instead of the developer's dev database.
 */
const env = process.env;

export const WEB_PORT = env["PLAYWRIGHT_WEB_PORT"] ?? "3000";
export const WEB_URL = `http://localhost:${WEB_PORT}`;

// The web build bakes NEXT_PUBLIC_API_URL in, so the API must listen where
// the build points (localhost:3001 when it was built with the variable unset).
export const API_URL = env["NEXT_PUBLIC_API_URL"] ?? "http://localhost:3001";
export const API_PORT = new URL(API_URL).port || "3001";

export const DATABASE_URL =
  env["E2E_DATABASE_URL"] ??
  "postgres://librehr_app:librehr_dev_password@localhost:5432/librehr";
export const DATABASE_MIGRATION_URL =
  env["E2E_DATABASE_MIGRATION_URL"] ??
  "postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr";

export const SMTP_PORT = env["E2E_SMTP_PORT"] ?? "1025";
export const MAILPIT_URL = env["E2E_MAILPIT_URL"] ?? "http://127.0.0.1:8025";

/** Passed to the API as SETUP_TOKEN so the spec can run the wizard. */
export const SETUP_TOKEN = "e2e-real-setup-token-not-a-secret-0123456789";
