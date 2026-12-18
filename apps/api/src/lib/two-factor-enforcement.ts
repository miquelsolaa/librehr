import type { Sql } from "postgres";
import { type AuthUser, isDeviceRole } from "@librehr/contracts";

/** Problem code of a request refused until the caller enrols TOTP (AUTH-003). */
export const TWO_FACTOR_ENROLMENT_REQUIRED = "TWO_FACTOR_ENROLMENT_REQUIRED";

/**
 * Whether an account must enrol TOTP before it may use the organization:
 * the organization requires 2FA and the account has none. Device accounts
 * (the `kiosk` role, ADR 0005) are exempt: a shared tablet is not a person
 * who could hold an authenticator, and the device-role middleware already
 * confines it to the kiosk punch.
 */
export function enrolmentRequired(state: {
  role: string;
  requireTwoFactor: boolean;
  twoFactorEnabled: boolean;
}): boolean {
  return (
    state.requireTwoFactor &&
    !state.twoFactorEnabled &&
    !isDeviceRole(state.role)
  );
}

/**
 * Reads the organization's setting and the account's enrolment, both live:
 * switching the setting on applies to open sessions and tokens at once, and
 * enrolling lifts the block on the next request. `organizations` and `users`
 * are global tables without RLS (like `GET /v1/me` reads them).
 */
export async function loadTwoFactorState(
  sql: Sql,
  user: Pick<AuthUser, "id" | "organizationId">,
): Promise<{ requireTwoFactor: boolean; twoFactorEnabled: boolean }> {
  const [row] = await sql<
    { requireTwoFactor: boolean; twoFactorEnabled: boolean }[]
  >`
    SELECT
      COALESCE((SELECT require_two_factor FROM organizations
                WHERE id = ${user.organizationId}), false) AS "requireTwoFactor",
      COALESCE((SELECT two_factor_enabled FROM users
                WHERE id = ${user.id}), false) AS "twoFactorEnabled"
  `;
  return {
    requireTwoFactor: row?.requireTwoFactor ?? false,
    twoFactorEnabled: row?.twoFactorEnabled ?? false,
  };
}
