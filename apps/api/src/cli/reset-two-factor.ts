import { createInterface } from "node:readline/promises";
import { resetTwoFactor } from "../lib/reset-two-factor.js";
import {
  OperatorMessage,
  openOperatorDatabase,
  reportOperatorFailure,
} from "./operator.js";

const LIFT_FLAG = "--lift-sso-enforcement";
const USAGE = `Usage: reset-two-factor [${LIFT_FLAG}]`;

// AUTH-003: the operator resets a lost second factor. Interactive only, so
// the address and the confirmation never land in shell history or logs.
// Connects as the schema owner (DATABASE_MIGRATION_URL), like crypto-rewrap:
// the runtime role cannot reset accounts (migration 0084).
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== LIFT_FLAG)) throw new OperatorMessage(USAGE);
  const liftSsoEnforcement = args.includes(LIFT_FLAG);
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new OperatorMessage("An interactive terminal is required.");
  // Connects lazily, after the prompts.
  const sql = openOperatorDatabase();
  try {
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const email = (await terminal.question("Account email: ")).trim();
    const confirmation = await terminal.question(
      `Turn off two-factor authentication and revoke sessions and access tokens for ${email}${
        liftSsoEnforcement
          ? ", and turn off 'Require SSO' where it is the only break-glass admin"
          : ""
      }? Type YES: `,
    );
    terminal.close();
    if (confirmation !== "YES") throw new OperatorMessage("Cancelled.");
    const result = await resetTwoFactor(sql, email, { liftSsoEnforcement });
    if (result.status === "not_found")
      throw new OperatorMessage("Account not found.");
    if (result.status === "sso_break_glass")
      throw new OperatorMessage(
        `Nothing changed: this account is the only administrator with two-factor authentication in ${result.organizations} organization(s) that require single sign-on, so without it nobody could sign in there if the identity provider fails. Have another administrator set up two-factor authentication or turn off "Require SSO" first, or run again with ${LIFT_FLAG} to turn "Require SSO" off in those organizations (audited).`,
      );
    process.stdout.write(
      "Two-factor authentication turned off. Sessions and access tokens revoked.\n",
    );
    if (result.ssoLifted > 0)
      process.stdout.write(
        `"Require SSO" turned off in ${result.ssoLifted} organization(s); an administrator can turn it on again once another admin has two-factor authentication.\n`,
      );
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) =>
  reportOperatorFailure(
    err,
    "Reset failed. Check the account, terminal and database connection.",
  ),
);
