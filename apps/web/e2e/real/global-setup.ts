import { execFileSync } from "node:child_process";
import { DATABASE_MIGRATION_URL } from "./real-env";

/**
 * Starts every run from an empty, fully migrated database: the setup wizard
 * (ORG-001) only runs once per instance, so a leftover organization would
 * fail the suite. Dropping the schema destroys data, so it only happens when
 * the caller opts in explicitly.
 */
export default function globalSetup(): void {
  if (process.env["E2E_ALLOW_DB_RESET"] !== "1") {
    throw new Error(
      "The real-API e2e suite drops and recreates the database schema. " +
        "Set E2E_ALLOW_DB_RESET=1 to confirm that the database in " +
        "E2E_DATABASE_MIGRATION_URL (default: the local dev database) may be wiped.",
    );
  }
  // Runs in @librehr/db so the web app never imports the database package.
  execFileSync(
    "pnpm",
    ["--filter", "@librehr/db", "exec", "tsx", "seeds/reset.ts", "--empty"],
    {
      // Migration NOTICEs go to stdout; errors still reach stderr.
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, DATABASE_MIGRATION_URL },
    },
  );
}
