// NOT-001: who may hear about a new request, read in one query.
import type { TenantTx } from "../with-tenant.js";

/** An active member with what notice routing needs about them. */
export interface NoticeCandidateRow {
  userId: string;
  role: string;
  /** Null only if the account row is missing. */
  email: string | null;
  /** The member's employee record in this organization, if any. */
  employeeId: string | null;
}

export class NoticeCandidateRepository {
  /**
   * Active members of the tenant (membership not expired) with their login
   * email and employee id. One round trip whatever the organization's size, so a
   * submission does not run queries per member inside its transaction
   * (audit findings 23 and 86).
   */
  async listActiveMembers(tx: TenantTx): Promise<NoticeCandidateRow[]> {
    const orgId = tx.__tenantContext.organizationId;
    return tx<NoticeCandidateRow[]>`
      SELECT ms.user_id AS "userId", ms.role, u.email,
             e.id AS "employeeId"
      FROM memberships ms
      LEFT JOIN users u ON u.id = ms.user_id
      -- At most one employee per (organization, user): 0074.
      LEFT JOIN employees e
        ON e.organization_id = ms.organization_id AND e.user_id = ms.user_id
      WHERE ms.organization_id = ${orgId}
        AND (ms.access_expires_at IS NULL OR ms.access_expires_at > now())
      ORDER BY ms.created_at, ms.user_id
    `;
  }
}
