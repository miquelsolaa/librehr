// Maps the API problem from POST /v1/auth/2fa/disable to a message key.
import { SSO_BREAK_GLASS_REQUIRED_CODE } from "@librehr/contracts";

export type DisableErrorKey =
  | "twoFactorDisableInvalidCode"
  | "twoFactorDisableSessionExpired"
  | "twoFactorDisableForbidden"
  | "twoFactorDisableRateLimited"
  | "twoFactorDisableBreakGlass"
  | "twoFactorDisableError";

/** Maps the API problem (RFC 9457) from POST /v1/auth/2fa/disable to a message. */
export function disableErrorKey(err: unknown): DisableErrorKey {
  if (typeof err !== "object" || err === null) return "twoFactorDisableError";
  const code = "code" in err ? err.code : undefined;
  const status = "status" in err ? err.status : undefined;
  if (code === "INVALID_2FA_CODE") return "twoFactorDisableInvalidCode";
  // AUTH-004: the last break-glass admin of an organization requiring SSO.
  if (code === SSO_BREAK_GLASS_REQUIRED_CODE)
    return "twoFactorDisableBreakGlass";
  if (status === 401) return "twoFactorDisableSessionExpired";
  if (status === 403) return "twoFactorDisableForbidden";
  if (status === 429) return "twoFactorDisableRateLimited";
  return "twoFactorDisableError";
}
