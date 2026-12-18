// SMTP transport settings shared by the API (password reset, invitations)
// and the worker (email.send, NOT-001 notices), so both refuse the same
// downgrade and give up after the same timeouts. Plain data: each app hands
// the result to its own nodemailer transport.

/**
 * `SMTP_TLS`:
 * - `starttls`: plain connection upgraded with STARTTLS; refuses to continue
 *   (and so to send credentials or mail) when the server does not offer it.
 * - `implicit`: TLS from the first byte (SMTPS, usually port 465).
 * - `none`: STARTTLS only when the server offers it, otherwise plaintext.
 *   For a relay on the same host or private network (Mailpit, a local
 *   Postfix); an on-path attacker can strip the offer.
 */
export const SMTP_TLS_MODES = ["starttls", "implicit", "none"] as const;
export type SmtpTlsMode = (typeof SMTP_TLS_MODES)[number];

/**
 * Explicit, short timeouts in milliseconds instead of nodemailer's defaults
 * (2 minutes to connect, 10 minutes of socket silence), so a firewalled or
 * stalled relay fails a try quickly instead of holding a worker for minutes.
 */
export const SMTP_TIMEOUTS = {
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
} as const;

/**
 * The effective mode when `SMTP_TLS` is unset: port 465 is SMTPS; any other
 * port requires STARTTLS in production and tries it opportunistically
 * elsewhere (local Mailpit offers no TLS).
 *
 * @example resolveSmtpTlsMode({ port: 587, production: true }) // "starttls"
 */
export function resolveSmtpTlsMode(input: {
  explicit?: SmtpTlsMode | undefined;
  port: number;
  production: boolean;
}): SmtpTlsMode {
  if (input.explicit) return input.explicit;
  if (input.port === 465) return "implicit";
  return input.production ? "starttls" : "none";
}

export interface SmtpTransportConfig {
  host: string;
  port: number;
  tls: SmtpTlsMode;
  user?: string | undefined;
  pass?: string | undefined;
}

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  tls: { minVersion: "TLSv1.2" };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  auth?: { user: string; pass: string };
}

/** nodemailer `createTransport` options for a configured relay. */
export function smtpTransportOptions(
  config: SmtpTransportConfig,
): SmtpTransportOptions {
  return {
    host: config.host,
    port: config.port,
    secure: config.tls === "implicit",
    requireTLS: config.tls === "starttls",
    // COMPLIANCE.md: TLS 1.2 or newer in transit, also when opportunistic.
    tls: { minVersion: "TLSv1.2" },
    ...SMTP_TIMEOUTS,
    ...(config.user && config.pass
      ? { auth: { user: config.user, pass: config.pass } }
      : {}),
  };
}
