// Approval delegations and decider candidates (LEA-004, LEA-008).
import type { TenantTx } from "../../with-tenant.js";
import type { LeaveDeciderCandidate } from "./types.js";

/** An approval delegation active on a given date (LEA-008). */
export interface ActiveDelegationRow {
  delegateEmployeeId: string;
  managerEmployeeId: string;
  /** Null when the delegator can no longer sign in or approve. */
  managerRole: string | null;
}

export class LeaveDelegationsRepository {
  async createApprovalDelegation(
    tx: TenantTx,
    data: {
      managerEmployeeId: string;
      delegateEmployeeId: string;
      startDate: string;
      endDate: string;
      reason?: string | undefined;
    },
  ): Promise<{
    id: string;
    organizationId: string;
    managerEmployeeId: string;
    delegateEmployeeId: string;
    startDate: string;
    endDate: string;
    reason: string | null;
    createdAt: Date;
  }> {
    const rows = await tx<
      {
        id: string;
        organizationId: string;
        managerEmployeeId: string;
        delegateEmployeeId: string;
        startDate: string;
        endDate: string;
        reason: string | null;
        createdAt: Date;
      }[]
    >`
      INSERT INTO approval_delegations (
        manager_employee_id, delegate_employee_id, start_date, end_date, reason
      ) VALUES (
        ${data.managerEmployeeId},
        ${data.delegateEmployeeId},
        ${data.startDate},
        ${data.endDate},
        ${data.reason ?? null}
      )
      RETURNING id, organization_id as "organizationId",
                manager_employee_id as "managerEmployeeId",
                delegate_employee_id as "delegateEmployeeId",
                start_date::text as "startDate", end_date::text as "endDate",
                reason, created_at as "createdAt"
    `;
    return rows[0]!;
  }

  /**
   * Approval delegations visible in `scope` (LEA-008). The scope is
   * explicit: `organization` lists every delegation of the tenant
   * (optionally those involving one employee), `participant` only those where
   * the employee is the manager or the delegate. There is no default, so a
   * missing employee can never widen a list to the whole organization.
   */
  async listApprovalDelegations(
    tx: TenantTx,
    scope:
      | { kind: "organization"; employeeId?: string | undefined }
      | { kind: "participant"; employeeId: string },
  ): Promise<
    {
      id: string;
      organizationId: string;
      managerEmployeeId: string;
      delegateEmployeeId: string;
      managerName?: string;
      delegateName?: string;
      startDate: string;
      endDate: string;
      reason: string | null;
      createdAt: Date;
    }[]
  > {
    const employeeId = scope.employeeId ?? null;
    return tx<
      {
        id: string;
        organizationId: string;
        managerEmployeeId: string;
        delegateEmployeeId: string;
        managerName: string;
        delegateName: string;
        startDate: string;
        endDate: string;
        reason: string | null;
        createdAt: Date;
      }[]
    >`
      SELECT ad.id, ad.organization_id as "organizationId",
             ad.manager_employee_id as "managerEmployeeId",
             ad.delegate_employee_id as "delegateEmployeeId",
             CONCAT(m.first_name, ' ', m.last_name) as "managerName",
             CONCAT(d.first_name, ' ', d.last_name) as "delegateName",
             ad.start_date::text as "startDate", ad.end_date::text as "endDate",
             ad.reason, ad.created_at as "createdAt"
      FROM approval_delegations ad
      JOIN employees m ON m.id = ad.manager_employee_id
      JOIN employees d ON d.id = ad.delegate_employee_id
      WHERE ((${scope.kind === "organization"} AND ${employeeId}::uuid IS NULL)
             OR ad.manager_employee_id = ${employeeId}::uuid
             OR ad.delegate_employee_id = ${employeeId}::uuid)
      ORDER BY ad.start_date DESC
    `;
  }

  /**
   * LEA-008: delegations naming `delegateEmployeeId` that are active on
   * `onDate`, with the delegating employee's current membership role. The
   * role is null without a linked user or membership, and also when the
   * delegator can no longer sign in (membership expired, TIM-008, or
   * termination effective in the organization's time zone, EMP-007: the
   * same liveness rule as `listOtherLeaveDeciderCandidates`). It is read at
   * decision time so callers can ignore a delegation whose manager no
   * longer approves.
   */
  async getActiveDelegationsForDelegate(
    tx: TenantTx,
    delegateEmployeeId: string,
    onDate: string,
  ): Promise<{ managerEmployeeId: string; managerRole: string | null }[]> {
    const rows = await this.activeDelegations(tx, onDate, delegateEmployeeId);
    return rows.map(({ managerEmployeeId, managerRole }) => ({
      managerEmployeeId,
      managerRole,
    }));
  }

  /**
   * Every delegation of the organization active on `onDate`, with the
   * delegate and the delegator's role under the same rule as
   * `getActiveDelegationsForDelegate`. One query, so a notice can find all
   * delegates without a lookup per member.
   */
  async getActiveDelegationsOn(
    tx: TenantTx,
    onDate: string,
  ): Promise<ActiveDelegationRow[]> {
    return this.activeDelegations(tx, onDate, null);
  }

  private async activeDelegations(
    tx: TenantTx,
    onDate: string,
    delegateEmployeeId: string | null,
  ): Promise<ActiveDelegationRow[]> {
    return tx<ActiveDelegationRow[]>`
      SELECT ad.delegate_employee_id as "delegateEmployeeId",
             ad.manager_employee_id as "managerEmployeeId",
             CASE
               WHEN ms.access_expires_at IS NOT NULL
                    AND ms.access_expires_at <= now() THEN NULL
               WHEN m.status = 'terminated'
                    AND (m.termination_date IS NULL
                         OR m.termination_date
                            <= (now() AT TIME ZONE o.timezone)::date) THEN NULL
               ELSE ms.role
             END as "managerRole"
      FROM approval_delegations ad
      JOIN organizations o ON o.id = ad.organization_id
      LEFT JOIN employees m ON m.id = ad.manager_employee_id
      LEFT JOIN memberships ms
        ON ms.user_id = m.user_id
       AND ms.organization_id = ad.organization_id
      WHERE ad.organization_id = ${tx.__tenantContext.organizationId}
        AND (${delegateEmployeeId}::uuid IS NULL
             OR ad.delegate_employee_id = ${delegateEmployeeId}::uuid)
        AND ad.start_date <= ${onDate}
        AND ad.end_date >= ${onDate}
    `;
  }

  /**
   * LEA-004 / LEA-008: members other than `excludeUserId` who can sign in
   * right now (membership not expired, TIM-008; termination not yet
   * effective, EMP-007: the conditions of `librehr_auth_membership`), with
   * whether each one is the requester's manager or an active delegate of
   * that manager on `onDate`, and that manager's role while they can still
   * sign in (`delegatorRole`). Roles and flags only, no personal data.
   */
  async listOtherLeaveDeciderCandidates(
    tx: TenantTx,
    input: {
      excludeUserId: string;
      managerEmployeeId: string | null;
      onDate: string;
    },
  ): Promise<LeaveDeciderCandidate[]> {
    const orgId = tx.__tenantContext.organizationId;
    const managerId = input.managerEmployeeId;
    return tx<LeaveDeciderCandidate[]>`
      SELECT m.user_id AS "userId", m.role,
             EXISTS (
               SELECT 1 FROM employees e
               WHERE e.id = ${managerId}::uuid AND e.user_id = m.user_id
             ) AS "isManager",
             EXISTS (
               SELECT 1 FROM approval_delegations ad
               JOIN employees d ON d.id = ad.delegate_employee_id
               WHERE ad.manager_employee_id = ${managerId}::uuid
                 AND d.user_id = m.user_id
                 AND ad.start_date <= ${input.onDate}
                 AND ad.end_date >= ${input.onDate}
             ) AS "isDelegate",
             (
               SELECT dm.role FROM employees de
               JOIN memberships dm
                 ON dm.user_id = de.user_id
                AND dm.organization_id = de.organization_id
               WHERE de.id = ${managerId}::uuid
                 AND (dm.access_expires_at IS NULL OR dm.access_expires_at > now())
                 AND NOT (
                   de.status = 'terminated'
                   AND (
                     de.termination_date IS NULL
                     OR de.termination_date <= (now() AT TIME ZONE o.timezone)::date
                   )
                 )
             ) AS "delegatorRole"
      FROM memberships m
      JOIN organizations o ON o.id = m.organization_id
      WHERE m.organization_id = ${orgId}
        AND m.user_id <> ${input.excludeUserId}
        AND (m.access_expires_at IS NULL OR m.access_expires_at > now())
        AND NOT EXISTS (
          SELECT 1 FROM employees e
          WHERE e.organization_id = m.organization_id
            AND e.user_id = m.user_id
            AND e.status = 'terminated'
            AND (
              e.termination_date IS NULL
              OR e.termination_date <= (now() AT TIME ZONE o.timezone)::date
            )
        )
    `;
  }
}
