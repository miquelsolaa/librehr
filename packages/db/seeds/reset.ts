import postgres from "postgres";
import { runMigrations } from "../src/migrate.js";
import { seedDevDatabase } from "./dev.js";

/**
 * Drops and recreates the public schema, applies every migration and, unless
 * `seed` is false, loads the dev seed. The real-API e2e suite resets without
 * the seed (`--empty`): seeded data marks the instance as set up, and that
 * suite starts from the first-run wizard.
 */
export async function resetDatabase(
  connectionUrl?: string,
  { seed = true }: { seed?: boolean } = {},
): Promise<void> {
  const url =
    connectionUrl ||
    process.env["DATABASE_MIGRATION_URL"] ||
    process.env["DATABASE_URL"] ||
    "postgres://librehr_owner:librehr_dev_password@localhost:5432/librehr";

  const sql = postgres(url, { max: 1 });

  try {
    process.stdout.write("Resetting database schema public...\n");
    await sql.unsafe(
      "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;",
    );
    await sql.end();

    await runMigrations(url);
    if (seed) {
      await seedDevDatabase(url);
      process.stdout.write("Database reset and re-seeded successfully.\n");
    } else {
      process.stdout.write("Database reset (migrations only, no seed).\n");
    }
  } catch (err) {
    await sql.end();
    throw err;
  }
}

if (process.argv[1] && process.argv[1].endsWith("reset.ts")) {
  resetDatabase(undefined, { seed: !process.argv.includes("--empty") }).catch(
    (err) => {
      process.stderr.write(`Reset error: ${String(err)}\n`);
      process.exit(1);
    },
  );
}
