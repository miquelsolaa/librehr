import crypto from "node:crypto";
import type { Sql } from "postgres";
import { hashBearerToken } from "@librehr/db";
import type { MailPort } from "../ports/mail.js";
import { logger } from "../middleware/logger.js";
import { verifyPassword } from "./password.js";

/**
 * AUTH-001 email verification.
 *
 * The emailed token is 32 random bytes (base64url); only its SHA-256 hex is
 * stored, with the address it was sent to. A token works once, until it
 * expires (24 h by default), and only while that address is still the
 * account's email. Requesting a new link spends the user's earlier unused
 * links, so at most one is ever valid. Confirming also needs the account
 * password, so a stranger who receives a link sent to a mistyped address
 * cannot verify it (and then get password reset links for the account).
 * Confirming grants no session.
 */

/** Default cap on links per account per hour, whatever IP asks for them. */
export const DEFAULT_VERIFICATION_LINKS_PER_HOUR = 3;

/** Default link lifetime: long enough to survive checking mail the next day. */
export const DEFAULT_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

export interface EmailVerificationOptions {
  /** Links per account per hour; further requests create nothing. */
  maxPerHour?: number;
  /** How long a link stays valid, in milliseconds. */
  ttlMs?: number;
}

/**
 * Creates a verification link token for `userId`, or null when the account
 * is unknown, already verified, or already got `maxPerHour` links in the
 * last hour. The cap is per account and kept in the database, so rotating
 * IPs cannot flood an inbox. Returns the address the link must be sent to.
 */
export async function createEmailVerificationToken(
  sql: Sql,
  userId: string,
  options: EmailVerificationOptions = {},
): Promise<{ email: string; token: string } | null> {
  const maxPerHour = options.maxPerHour ?? DEFAULT_VERIFICATION_LINKS_PER_HOUR;
  const ttlMs = options.ttlMs ?? DEFAULT_VERIFICATION_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
    throw new RangeError("ttlMs must be a positive integer");
  }
  const token = crypto.randomBytes(32).toString("base64url");
  // TEN-1 (D-10): one function call does the retention sweep, the account
  // lock, the per-account cap and the link insert (migration 0058). Nothing
  // is issued for a verified or unknown account.
  const [row] = await sql<{ email: string | null }[]>`
    SELECT public.librehr_auth_issue_email_verification(
      ${userId}::uuid, ${hashBearerToken(token)}, ${ttlMs / 1000}::double precision,
      ${maxPerHour}::int) AS email`;
  return row?.email ? { email: row.email, token } : null;
}

export type EmailVerificationResult =
  | { status: "verified"; userId: string }
  | { status: "invalid_token" }
  | { status: "invalid_password" };

/**
 * Creates a link for `userId` and emails it, without blocking the caller:
 * the response must not wait on SMTP. Nothing is sent when the account is
 * already verified or over its hourly cap. Failures are logged with the
 * error class and code only, since SMTP messages often quote the recipient.
 */
export function sendEmailVerification(
  sql: Sql,
  mail: { mailPort: MailPort; appUrl: string },
  userId: string,
  locale: string | undefined,
  options: EmailVerificationOptions = {},
): void {
  void createEmailVerificationToken(sql, userId, options)
    .then((created) => {
      if (!created) return;
      const message = emailVerificationEmail(
        mail.appUrl,
        locale,
        created.token,
        options.ttlMs,
      );
      return mail.mailPort.sendMail({ to: created.email, ...message });
    })
    .catch((err: unknown) => {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String(err.code)
          : undefined;
      logger.error(
        { errName: err instanceof Error ? err.name : "unknown", code },
        "email verification email failed",
      );
    });
}

/**
 * Marks the account's email as verified with a link token and the account
 * password: spends the token and audits the verification in each of the
 * user's organizations, in one transaction (librehr_auth_verify_email,
 * migration 0043).
 *
 * The token is looked up first, so the password is checked against the
 * account the link belongs to. A wrong password spends nothing, so the
 * owner can still use the link. Accounts without a password (single sign-on
 * only) cannot confirm this way. `invalid_token` covers an unknown, used,
 * expired or no longer matching token.
 */
export async function verifyEmailWithToken(
  sql: Sql,
  token: string,
  password: string,
): Promise<EmailVerificationResult> {
  const tokenHash = hashBearerToken(token);
  const [link] = await sql<{ userId: string; passwordHash: string | null }[]>`
    SELECT user_id AS "userId", password_hash AS "passwordHash"
    FROM public.librehr_auth_email_verification_link(${tokenHash}::text)`;
  if (!link) return { status: "invalid_token" };
  if (!(await verifyPassword(password, link.passwordHash))) {
    return { status: "invalid_password" };
  }
  // The function re-checks the token under lock: it may have been spent or
  // the email changed since the lookup above.
  const [row] = await sql<{ userId: string | null }[]>`
    SELECT librehr_auth_verify_email(${tokenHash}, ${link.userId}::uuid)
      AS "userId"`;
  return row?.userId
    ? { status: "verified", userId: row.userId }
    : { status: "invalid_token" };
}

export type VerificationLocale = "ca" | "es" | "en";

const copy: Record<
  VerificationLocale,
  {
    subject: string;
    intro: string;
    action: string;
    outro: (hours: number) => string;
  }
> = {
  ca: {
    subject: "Confirma la teva adreça electrònica a LibreHR",
    intro:
      "S'ha creat un compte de LibreHR amb aquesta adreça electrònica. Si l'has creat tu, confirma-la amb la contrasenya del compte. Si no l'has creat tu, no la confirmis: ignora aquest correu.",
    action: "Confirma l'adreça electrònica",
    outro: (hours) =>
      `L'enllaç caduca d'aquí a ${hours} ${hours === 1 ? "hora" : "hores"} i només es pot fer servir una vegada.`,
  },
  es: {
    subject: "Confirma tu dirección de correo en LibreHR",
    intro:
      "Se ha creado una cuenta de LibreHR con esta dirección de correo. Si la has creado tú, confírmala con la contraseña de la cuenta. Si no la has creado tú, no la confirmes: ignora este correo.",
    action: "Confirmar la dirección de correo",
    outro: (hours) =>
      `El enlace caduca en ${hours} ${hours === 1 ? "hora" : "horas"} y solo se puede usar una vez.`,
  },
  en: {
    subject: "Confirm your email address on LibreHR",
    intro:
      "A LibreHR account was created with this email address. If you created it, confirm the address with the account password. If you did not, do not confirm it: ignore this email.",
    action: "Confirm email address",
    outro: (hours) =>
      `The link expires in ${hours} ${hours === 1 ? "hour" : "hours"} and works only once.`,
  },
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const isLocale = (value: string | undefined): value is VerificationLocale =>
  value === "ca" || value === "es" || value === "en";

/**
 * The verification email, in `locale` or Catalan when it is not supported.
 * The link is absolute (APP_URL) and carries the token in the URL fragment,
 * which browsers never send to a server, so it stays out of web server and
 * proxy logs. `ttlMs` is the link lifetime the email announces, rounded up
 * to whole hours.
 */
export function emailVerificationEmail(
  appUrl: string,
  locale: string | undefined,
  token: string,
  ttlMs: number = DEFAULT_VERIFICATION_TTL_MS,
): { subject: string; html: string; text: string } {
  const lang: VerificationLocale = isLocale(locale) ? locale : "ca";
  const t = copy[lang];
  const outro = t.outro(Math.max(1, Math.ceil(ttlMs / 3_600_000)));
  const url = `${appUrl.replace(/\/+$/, "")}/${lang}/verify-email#token=${encodeURIComponent(token)}`;
  return {
    subject: t.subject,
    html: `<p>${escapeHtml(t.intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(t.action)}</a></p><p>${escapeHtml(outro)}</p>`,
    text: `${t.intro}\n\n${t.action}: ${url}\n\n${outro}`,
  };
}
