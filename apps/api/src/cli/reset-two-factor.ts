import { createInterface } from "node:readline/promises";
import postgres from "postgres";
import { resetTwoFactor } from "../lib/reset-two-factor.js";

// AUTH-003: the operator resets a lost second factor. Interactive only, so
// the address and the confirmation never land in shell history or logs.
async function main(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("An interactive terminal is required");
  if (process.argv.length !== 2)
    throw new Error("This command does not accept arguments");
  const databaseUrl = process.env["DATABASE_URL"];
  if (!databaseUrl) throw new Error("DATABASE_URL must be configured");
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const email = (await terminal.question("Account email: ")).trim();
  const confirmation = await terminal.question(
    `Turn off two-factor authentication and revoke sessions and access tokens for ${email}? Type YES: `,
  );
  terminal.close();
  if (confirmation !== "YES") throw new Error("Cancelled");
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    if (!(await resetTwoFactor(sql, email)))
      throw new Error("Account not found");
    process.stdout.write(
      "Two-factor authentication turned off. Sessions and access tokens revoked.\n",
    );
  } finally {
    await sql.end();
  }
}

main().catch(() => {
  process.stderr.write(
    "Reset failed. Check the account, terminal and database connection.\n",
  );
  process.exitCode = 1;
});
