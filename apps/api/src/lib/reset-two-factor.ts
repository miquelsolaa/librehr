import type { Sql } from "postgres";
import { AccountEmailSchema } from "@librehr/contracts";
import { lockAuditOrganizations } from "@librehr/db";

export interface ResetTwoFactorOptions {
  /**
   * AUTH-004: also turn "Require SSO" off in each organization where this
   * account is the only break-glass admin, so somebody can still sign in
   * with a password there. Without it such a reset is refused.
   */
  liftSsoEnforcement?: boolean;
}

export type ResetTwoFactorResult =
  | { status: "not_found" }
  /** Nothing changed: the reset would strand these organizations. */
  | { status: "sso_break_glass"; organizations: number }
  | { status: "reset"; ssoLifted: number };

/**
 * The operator's reset of a lost second factor (AUTH-003), for accounts an
 * administrator cannot reset: their own, a sole admin's, or one with a
 * membership in several organizations. Clears the factor, ends every session
 * and personal access token, and writes `auth.2fa.reset` (no named actor) in
 * each organization of the account, all in one transaction.
 *
 * `sql` must connect as the schema owner (DATABASE_MIGRATION_URL): the
 * runtime role cannot call `librehr_auth_reset_two_factor` (0084).
 *
 * @example
 * const result = await resetTwoFactor(owner, "ana@example.com");
 * if (result.status === "sso_break_glass") askForLiftSsoFlag();
 */
export async function resetTwoFactor(
  sql: Sql,
  email: string,
  options: ResetTwoFactorOptions = {},
): Promise<ResetTwoFactorResult> {
  const address = AccountEmailSchema.parse(email);
  const lift = options.liftSsoEnforcement === true;
  return sql.begin(async (tx): Promise<ResetTwoFactorResult> => {
    // Migration 0084: refuses (sso_blocked rows, nothing changed) or clears
    // the factor, deletes the sessions, and lists the account's organizations
    // (one row with a null organization if none).
    const rows = await tx<
      {
        userId: string;
        organizationId: string | null;
        ssoBlocked: boolean;
        ssoLiftedConfig: string | null;
      }[]
    >`
      SELECT user_id AS "userId", organization_id AS "organizationId",
             sso_blocked AS "ssoBlocked", sso_lifted_config AS "ssoLiftedConfig"
      FROM public.librehr_auth_reset_two_factor(${address}, ${lift})`;
    const userId = rows[0]?.userId;
    if (!userId) return { status: "not_found" };
    if (rows.some((row) => row.ssoBlocked))
      return { status: "sso_break_glass", organizations: rows.length };
    const revoked = await tx<{ id: string; organization_id: string }[]>`
      SELECT id, organization_id FROM librehr_revoke_user_tokens(${userId}::uuid)`;
    const organizations = rows.filter(
      (row): row is typeof row & { organizationId: string } =>
        row.organizationId !== null,
    );
    await lockAuditOrganizations(
      tx,
      organizations.map((row) => row.organizationId),
    );
    for (const { organizationId, ssoLiftedConfig } of organizations) {
      const tokensRevoked = revoked.filter(
        (token) => token.organization_id === organizationId,
      ).length;
      await tx`SELECT set_config('app.current_org', ${organizationId}, true)`;
      if (ssoLiftedConfig)
        await tx`INSERT INTO audit_log
          (organization_id, actor_id, action, resource_type, resource_id, metadata)
          VALUES (${organizationId}, NULL, 'sso_config.updated',
            'sso_configurations', ${ssoLiftedConfig},
            ${tx.json({
              enforceSso: false,
              previousEnforceSso: true,
              source: "operator_reset_two_factor",
            })})`;
      await tx`INSERT INTO audit_log
        (organization_id, actor_id, action, resource_type, resource_id, metadata)
        VALUES (${organizationId}, NULL, 'auth.2fa.reset', 'user', ${userId},
          ${tx.json({ operator: true, tokensRevoked })})`;
    }
    return {
      status: "reset",
      ssoLifted: organizations.filter((row) => row.ssoLiftedConfig).length,
    };
  });
}
