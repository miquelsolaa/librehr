import postgres from "postgres";
import { configureEnvelopeKeys } from "@librehr/db";
import { loadEnv } from "../env.js";
import { logger } from "../middleware/logger.js";
import { runCryptoRewrap } from "../lib/crypto-rewrap.js";
import { openStorage } from "../adapters/storage-open.js";

// Operator command: re-encrypts every stored secret under the active
// ENVELOPE_MASTER_KEY as a version 2 envelope, and every stored document file
// under the active key (see docs/guides/self-hosting.md, "Rotating the
// encryption key"). Runs with the owner URL, like migrations, and opens the
// same document storage as the API.
// Usage: crypto-rewrap [--dry-run]
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--dry-run")) {
    throw new Error("Usage: crypto-rewrap [--dry-run]");
  }
  const dryRun = args.includes("--dry-run");
  const env = loadEnv();
  configureEnvelopeKeys({
    active: { id: env.ENVELOPE_KEY_ID, key: env.ENVELOPE_MASTER_KEY },
    previous: env.ENVELOPE_PREVIOUS_KEYS,
  });
  const sql = postgres(env.DATABASE_MIGRATION_URL, {
    max: 1,
    onnotice: () => {},
  });
  try {
    const storage = await openStorage(env);
    const result = await runCryptoRewrap(sql, { dryRun, logger, storage });
    if (result.failed > 0) {
      // The rows are named in the warnings above; never their values.
      process.stderr.write(
        `${result.failed} value(s) or document file(s) could not be decrypted and were left unchanged; see the warnings. Keep every previous key until this reports 0.\n`,
      );
      process.exitCode = 1;
    } else if (!dryRun) {
      process.stdout.write(
        "Every stored value and document file is now under the active key. Previous keys are no longer needed once your backups made before this run have expired.\n",
      );
    }
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  // Only our own messages: env and envelope errors never carry values.
  process.stderr.write(
    `Rewrap failed: ${err instanceof Error ? err.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
