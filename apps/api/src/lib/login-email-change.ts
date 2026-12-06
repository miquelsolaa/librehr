import { randomBytes } from "node:crypto";
import type { Sql } from "postgres";
import { hashBearerToken } from "@librehr/db";
import {
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
} from "../errors/index.js";
import type { AuthSession } from "../ports/auth.js";
import { verifyPassword } from "./password.js";

export type LoginEmailChangeIssue =
  | { status: "issued"; token: string; previousEmail: string }
  | { status: "capped" };

/** Check the password before reserving a link under the account lock. */
export async function issueLoginEmailChange(
  sql: Sql,
  session: AuthSession,
  newEmail: string,
  currentPassword: string,
): Promise<LoginEmailChangeIssue> {
  const [user] = await sql<{ passwordHash: string | null }[]>`
    SELECT password_hash AS "passwordHash" FROM users WHERE id = ${session.user.id}`;
  if (!user?.passwordHash) {
    throw new ForbiddenError({
      code: "LOGIN_EMAIL_PASSWORD_REQUIRED",
      detail: "Changing the login email requires an account password",
    });
  }
  const invalidCredentials = () =>
    new UnauthorizedError({
      code: "INVALID_CREDENTIALS",
      detail: "Invalid password or session",
    });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw invalidCredentials();
  }

  const token = randomBytes(32).toString("base64url");
  const [issued] = await sql<
    {
      outcome: "issued" | "unchanged" | "capped" | "invalid_credentials";
      previous_email: string | null;
    }[]
  >`
    SELECT * FROM public.librehr_auth_issue_login_email_change(
      ${session.user.id}::uuid,
      ${hashBearerToken(session.token)},
      ${hashBearerToken(user.passwordHash)},
      ${newEmail},
      ${hashBearerToken(token)}
    )`;
  if (issued?.outcome === "unchanged") {
    throw new ConflictError({
      code: "LOGIN_EMAIL_UNCHANGED",
      detail: "Enter a different email address",
    });
  }
  if (issued?.outcome === "capped") return { status: "capped" };
  if (issued?.outcome !== "issued" || !issued.previous_email) {
    throw invalidCredentials();
  }
  return { status: "issued", token, previousEmail: issued.previous_email };
}

export async function confirmLoginEmailChange(
  sql: Sql,
  session: AuthSession,
  token: string,
): Promise<"confirmed" | "conflict" | "invalid"> {
  const [row] = await sql<{ outcome: "confirmed" | "conflict" | "invalid" }[]>`
    SELECT public.librehr_auth_confirm_login_email_change(
      ${session.user.id}::uuid, ${hashBearerToken(session.token)}, ${hashBearerToken(token)}
    ) AS outcome`;
  return row?.outcome ?? "invalid";
}
