// Leave types and leave policies (LEA-001, LEA-002): catalogue reads and policy writes.
import type { TenantTx } from "../../with-tenant.js";
import type { LeavePolicyRow, LeaveTypeRow } from "./types.js";

const POLICY_COLUMNS = `id, organization_id as "organizationId", leave_type_id as "leaveTypeId",
  name, annual_allowance_days::float as "annualAllowanceDays",
  accrual_method as "accrualMethod", carryover_max_days::float as "carryoverMaxDays",
  carryover_expiry_months as "carryoverExpiryMonths",
  allow_negative_balance as "allowNegativeBalance",
  full_time_hours_per_week::float as "fullTimeHoursPerWeek",
  carryover_enforced as "carryoverEnforced",
  created_at as "createdAt", updated_at as "updatedAt"`;

export class LeaveTypesRepository {
  async getLeaveTypes(tx: TenantTx): Promise<LeaveTypeRow[]> {
    return tx<LeaveTypeRow[]>`
      SELECT id, organization_id as "organizationId", name, code,
             is_paid as "isPaid", requires_approval as "requiresApproval",
             requires_attachment as "requiresAttachment",
             legal_reference as "legalReference", description,
             half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
             color, created_at as "createdAt", updated_at as "updatedAt"
      FROM leave_types
      ORDER BY name ASC
    `;
  }

  /** A leave type of the current tenant, or null (RLS hides other tenants). */
  async findLeaveTypeById(
    tx: TenantTx,
    id: string,
  ): Promise<LeaveTypeRow | null> {
    const rows = await tx<LeaveTypeRow[]>`
      SELECT id, organization_id as "organizationId", name, code,
             is_paid as "isPaid", requires_approval as "requiresApproval",
             requires_attachment as "requiresAttachment",
             legal_reference as "legalReference", description,
             half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
             color, created_at as "createdAt", updated_at as "updatedAt"
      FROM leave_types
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      LIMIT 1
    `;
    return rows[0] ?? null;
  }

  /**
   * Leave types the employee has ever been assigned a policy for
   * (LEA-002/LEA-004). Only these are entitlements whose balance limits a
   * request; any other type (sick leave, statutory permits) never is.
   */
  async listPolicyLeaveTypeIds(
    tx: TenantTx,
    employeeId: string,
  ): Promise<Set<string>> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<{ leaveTypeId: string }[]>`
      SELECT DISTINCT p.leave_type_id AS "leaveTypeId"
      FROM leave_policy_assignments a
      JOIN leave_policies p ON p.id = a.leave_policy_id
      WHERE a.organization_id = ${orgId}
        AND p.organization_id = ${orgId}
        AND a.employee_id = ${employeeId}
    `;
    return new Set(rows.map((r) => r.leaveTypeId));
  }

  /**
   * Whether the employee's policy in force on `onDate` for this leave type
   * lets the balance go negative (LEA-004): the assignment with the latest
   * `effective_from` on or before that date. False when no policy is in
   * force yet, the conservative default.
   */
  async policyAllowsNegativeBalance(
    tx: TenantTx,
    input: { employeeId: string; leaveTypeId: string; onDate: string },
  ): Promise<boolean> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<{ allowNegativeBalance: boolean }[]>`
      SELECT p.allow_negative_balance AS "allowNegativeBalance"
      FROM leave_policy_assignments a
      JOIN leave_policies p ON p.id = a.leave_policy_id
      WHERE a.organization_id = ${orgId}
        AND p.organization_id = ${orgId}
        AND a.employee_id = ${input.employeeId}
        AND p.leave_type_id = ${input.leaveTypeId}
        AND a.effective_from <= ${input.onDate}::date
      ORDER BY a.effective_from DESC, a.created_at DESC, a.id DESC
      LIMIT 1
    `;
    return rows[0]?.allowNegativeBalance ?? false;
  }

  async createLeaveType(
    tx: TenantTx,
    data: {
      name: string;
      code: string;
      isPaid?: boolean | undefined;
      requiresApproval?: boolean | undefined;
      requiresAttachment?: boolean | undefined;
      legalReference?: string | undefined;
      description?: string | undefined;
      halfDaysAllowed?: boolean | undefined;
      countsWorkingDays?: boolean | undefined;
      color?: string | undefined;
    },
  ): Promise<LeaveTypeRow> {
    const rows = await tx<LeaveTypeRow[]>`
      INSERT INTO leave_types (
        name, code, is_paid, requires_approval,
        requires_attachment, legal_reference, description,
        half_days_allowed, counts_working_days, color
      ) VALUES (
        ${data.name},
        ${data.code},
        ${data.isPaid ?? true},
        ${data.requiresApproval ?? true},
        ${data.requiresAttachment ?? false},
        ${data.legalReference ?? null},
        ${data.description ?? null},
        ${data.halfDaysAllowed ?? true},
        ${data.countsWorkingDays ?? true},
        ${data.color ?? "#3b82f6"}
      )
      RETURNING id, organization_id as "organizationId", name, code,
                is_paid as "isPaid", requires_approval as "requiresApproval",
                requires_attachment as "requiresAttachment",
                legal_reference as "legalReference", description,
                half_days_allowed as "halfDaysAllowed", counts_working_days as "countsWorkingDays",
                color, created_at as "createdAt", updated_at as "updatedAt"
    `;
    return rows[0]!;
  }

  async getLeavePolicies(tx: TenantTx): Promise<LeavePolicyRow[]> {
    return tx<LeavePolicyRow[]>`
      SELECT ${tx.unsafe(POLICY_COLUMNS)}
      FROM leave_policies
      ORDER BY name ASC
    `;
  }

  async createLeavePolicy(
    tx: TenantTx,
    data: {
      leaveTypeId: string;
      name: string;
      annualAllowanceDays?: number | undefined;
      accrualMethod?: string | undefined;
      carryoverMaxDays?: number | undefined;
      carryoverExpiryMonths?: number | undefined;
      allowNegativeBalance?: boolean | undefined;
      fullTimeHoursPerWeek?: number | null | undefined;
      carryoverEnforced?: boolean | undefined;
    },
  ): Promise<LeavePolicyRow> {
    const rows = await tx<LeavePolicyRow[]>`
      INSERT INTO leave_policies (
        leave_type_id, name, annual_allowance_days, accrual_method,
        carryover_max_days, carryover_expiry_months, allow_negative_balance,
        full_time_hours_per_week, carryover_enforced
      ) VALUES (
        ${data.leaveTypeId},
        ${data.name},
        ${data.annualAllowanceDays ?? 22.0},
        ${data.accrualMethod ?? "monthly"},
        ${data.carryoverMaxDays ?? 5.0},
        ${data.carryoverExpiryMonths ?? 3},
        ${data.allowNegativeBalance ?? false},
        ${data.fullTimeHoursPerWeek ?? null},
        ${data.carryoverEnforced ?? false}
      )
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0]!;
  }

  /**
   * Locks one policy of the current tenant for an update and returns its
   * current full-time week and its leave type's code, or null.
   */
  async lockLeavePolicy(
    tx: TenantTx,
    id: string,
  ): Promise<{
    fullTimeHoursPerWeek: number | null;
    carryoverEnforced: boolean;
    leaveTypeCode: string;
  } | null> {
    const orgId = tx.__tenantContext.organizationId;
    const rows = await tx<
      {
        fullTimeHoursPerWeek: number | null;
        carryoverEnforced: boolean;
        leaveTypeCode: string;
      }[]
    >`
      SELECT p.full_time_hours_per_week::float AS "fullTimeHoursPerWeek",
             p.carryover_enforced AS "carryoverEnforced",
             t.code AS "leaveTypeCode"
      FROM leave_policies p
      JOIN leave_types t ON t.id = p.leave_type_id AND t.organization_id = ${orgId}
      WHERE p.id = ${id} AND p.organization_id = ${orgId}
      FOR UPDATE OF p
    `;
    return rows[0] ?? null;
  }

  /**
   * Sets or clears a policy's full-time week (LEA-002, issue #118). Null
   * turns part-time proration off (FTE 1.0). Returns null when the policy is
   * not the current tenant's.
   */
  async updateLeavePolicyFullTimeHours(
    tx: TenantTx,
    id: string,
    fullTimeHoursPerWeek: number | null,
  ): Promise<LeavePolicyRow | null> {
    const rows = await tx<LeavePolicyRow[]>`
      UPDATE leave_policies
      SET full_time_hours_per_week = ${fullTimeHoursPerWeek}, updated_at = now()
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0] ?? null;
  }

  /**
   * Turns the carry-over cap, forfeit and expiry of a policy on or off
   * (LEA-002, #132). Returns null when the policy is not the current
   * tenant's.
   */
  async updateLeavePolicyCarryoverEnforced(
    tx: TenantTx,
    id: string,
    carryoverEnforced: boolean,
  ): Promise<LeavePolicyRow | null> {
    const rows = await tx<LeavePolicyRow[]>`
      UPDATE leave_policies
      SET carryover_enforced = ${carryoverEnforced}, updated_at = now()
      WHERE id = ${id} AND organization_id = ${tx.__tenantContext.organizationId}
      RETURNING ${tx.unsafe(POLICY_COLUMNS)}
    `;
    return rows[0] ?? null;
  }
}
