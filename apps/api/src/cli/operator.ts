import postgres, { type Sql } from "postgres";
import { loadEnv } from "../env.js";

/** A refusal whose message is safe and useful to print as is. */
export class OperatorMessage extends Error {}

/**
 * The schema-owner connection (DATABASE_MIGRATION_URL) for the account
 * commands, like crypto-rewrap: the runtime role `librehr_app` cannot call
 * the operator functions (migration 0084), so a compromised API process
 * cannot reset passwords or second factors through them. The environment is
 * validated by loadEnv, whose messages name variables, never their values.
 */
export function openOperatorDatabase(): Sql {
  let url: string;
  try {
    url = loadEnv().DATABASE_MIGRATION_URL;
  } catch (err) {
    throw new OperatorMessage(
      err instanceof Error
        ? err.message
        : "Invalid API environment configuration",
    );
  }
  return postgres(url, { max: 1, onnotice: () => {} });
}

/** Prints our own messages, or `fallback` for anything else (no details). */
export function reportOperatorFailure(err: unknown, fallback: string): void {
  process.stderr.write(
    err instanceof OperatorMessage ? `${err.message}\n` : `${fallback}\n`,
  );
  process.exitCode = 1;
}
