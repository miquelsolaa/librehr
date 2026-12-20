export interface SmtpErrorFields {
  errorName: string;
  /** nodemailer's error code (EAUTH, ECONNECTION, ETIMEDOUT, EENVELOPE ...). */
  errorCode?: string;
  /** SMTP reply code of the server (535 bad credentials, 550 rejected ...). */
  responseCode?: number;
}

/**
 * Loggable facts of a mail transport failure. The message, the server's
 * response text and the envelope are left out: they often quote the
 * recipient address. The code is only kept when it looks like a code.
 */
export function smtpErrorFields(err: unknown): SmtpErrorFields {
  if (!(err instanceof Error)) return { errorName: "UnknownError" };
  const { code, responseCode } = err as {
    code?: unknown;
    responseCode?: unknown;
  };
  return {
    errorName: err.name,
    ...(typeof code === "string" && /^[A-Z][A-Z0-9_]{1,31}$/.test(code)
      ? { errorCode: code }
      : {}),
    ...(typeof responseCode === "number" &&
    Number.isInteger(responseCode) &&
    responseCode >= 200 &&
    responseCode < 600
      ? { responseCode }
      : {}),
  };
}
