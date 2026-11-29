import { loadEnv } from "../env.js";
import { resolveSetupToken } from "../lib/setup-token.js";

// ORG-001: prints the token the first-run wizard asks for. It reads the same
// configuration as the API (SETUP_TOKEN, or the value derived from
// SESSION_SECRET), so run it where the API runs, e.g.
// `docker compose exec api node --import tsx apps/api/src/cli/setup-token.ts`.
function main(): void {
  if (process.argv.length !== 2)
    throw new Error("This command does not accept arguments");
  const env = loadEnv();
  const token = resolveSetupToken({
    setupToken: env.SETUP_TOKEN,
    sessionSecret: env.SESSION_SECRET,
  });
  if (!token) throw new Error("SESSION_SECRET or SETUP_TOKEN is required");
  // stdout only, for the operator's terminal; never through the logger.
  process.stdout.write(`${token}\n`);
}

try {
  main();
} catch (err) {
  // loadEnv's messages name variables, never their values.
  process.stderr.write(
    `Could not compute the setup token: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
}
