import type { TenantTx } from "../with-tenant.js";

/**
 * Last-admin protection (finding 16): an organization keeps at least one
 * active administrator, so somebody can still invite people, change settings
 * and reverse mistakes. Read under the tenant's RLS.
 */
export class LastAdminRepository {
  /**
   * Whether `userId` is the current organization's only active admin, so
   * terminating or demoting them would leave nobody with `org.write`.
   * Active: role admin, access not expired, and no employee record marked
   * terminated, whatever its date (a future termination will take effect).
   *
   * Locks the organization row until commit first, like the AUTH-004
   * break-glass guard, so two requests that each remove one of two admins
   * cannot both pass.
   *
   * @example
   * if (await lastAdmin.isLastActiveAdmin(tx, target.userId))
   *   throw new LastAdminError();
   */
  async isLastActiveAdmin(tx: TenantTx, userId: string): Promise<boolean> {
    await tx`
      SELECT id FROM organizations
      WHERE id = current_setting('app.current_org', true)::uuid
      FOR NO KEY UPDATE
    `;
    const [row] = await tx<{ target: boolean | null; others: number }[]>`
      SELECT bool_or(m.user_id = ${userId}::uuid) AS target,
             count(*) FILTER (WHERE m.user_id <> ${userId}::uuid)::int AS others
      FROM memberships m
      WHERE m.role = 'admin'
        AND (m.access_expires_at IS NULL OR m.access_expires_at > now())
        AND NOT EXISTS (
          SELECT 1 FROM employees e
          WHERE e.organization_id = m.organization_id
            AND e.user_id = m.user_id
            AND e.status = 'terminated'
        )
    `;
    return row?.target === true && row.others === 0;
  }
}
