import type { TenantTx } from "../with-tenant.js";
import type {
  DataSubjectDelegation,
  DataSubjectLeadRole,
  DataSubjectPolicyAssignment,
  DataSubjectSchedule,
  DataSubjectShiftAssignment,
  DataSubjectShiftSwap,
  DataSubjectTimeBankRecord,
  DataSubjectTimesheetClosure,
} from "./dsr-subject-types.js";
import { DsrAccountSections, dsrIso as iso } from "./dsr-account-sections.js";

/**
 * ADM-004 work categories (schedules, shifts, time bank, closures,
 * delegations, lead roles) read straight from the tables. Where another
 * person is involved only the subject's role is exported, never the other
 * party's id. Every personal-data column is classified in dsr-coverage.ts.
 */
export class DsrWorkSections {
  async schedules(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectSchedule[]> {
    return tx<DataSubjectSchedule[]>`
      SELECT s.name AS "scheduleName", s.type, s.weekly_hours::float8 AS "weeklyHours",
             es.effective_from::text AS "effectiveFrom", es.effective_to::text AS "effectiveTo"
      FROM employee_schedules es
      JOIN schedules s ON s.id = es.schedule_id
      WHERE es.employee_id = ${employeeId}
        AND es.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY es.effective_from, es.id
    `;
  }

  async leavePolicyAssignments(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectPolicyAssignment[]> {
    return tx<DataSubjectPolicyAssignment[]>`
      SELECT p.name AS "policyName", a.effective_from::text AS "effectiveFrom"
      FROM leave_policy_assignments a
      JOIN leave_policies p ON p.id = a.leave_policy_id
      WHERE a.employee_id = ${employeeId}
        AND a.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY a.effective_from, a.id
    `;
  }

  async shiftAssignments(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectShiftAssignment[]> {
    return tx<DataSubjectShiftAssignment[]>`
      SELECT a.date::text AS date, t.name AS "shiftName",
             t.start_time::text AS "startTime", t.end_time::text AS "endTime",
             a.status, a.notes
      FROM shift_assignments a
      LEFT JOIN shift_templates t ON t.id = a.shift_template_id
      WHERE a.employee_id = ${employeeId}
        AND a.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY a.date, a.id
    `;
  }

  /** Swaps the person asked for or was asked to take; the other party is not named. */
  async shiftSwaps(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectShiftSwap[]> {
    const rows = await tx<
      (Omit<DataSubjectShiftSwap, "decidedAt" | "createdAt"> & {
        decidedAt: Date | null;
        createdAt: Date;
      })[]
    >`
      SELECT CASE WHEN requester_id = ${employeeId} THEN 'requester' ELSE 'target' END AS role,
             requester_date::text AS "requesterDate", target_date::text AS "targetDate",
             reason, status, decided_at AS "decidedAt", created_at AS "createdAt"
      FROM shift_swaps
      WHERE (requester_id = ${employeeId} OR target_employee_id = ${employeeId})
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY created_at, id
    `;
    return rows.map((r) => ({
      ...r,
      decidedAt: iso(r.decidedAt),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async timeBankRecords(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectTimeBankRecord[]> {
    const rows = await tx<
      (Omit<DataSubjectTimeBankRecord, "createdAt"> & { createdAt: Date })[]
    >`
      SELECT reference_date::text AS "referenceDate", type, minutes, notes,
             created_at AS "createdAt"
      FROM time_bank_records
      WHERE employee_id = ${employeeId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY reference_date, created_at, id
    `;
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  }

  async timesheetClosures(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectTimesheetClosure[]> {
    const rows = await tx<
      (Omit<DataSubjectTimesheetClosure, "createdAt"> & { createdAt: Date })[]
    >`
      SELECT period_start::text AS "periodStart", period_end::text AS "periodEnd",
             action, reason, time_zone AS "timeZone", totals, created_at AS "createdAt"
      FROM timesheet_closures
      WHERE employee_id = ${employeeId}
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY period_start, created_at, id
    `;
    return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
  }

  /** LEA-008 delegations the person gave or received; the other party is not named. */
  async approvalDelegations(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectDelegation[]> {
    return tx<DataSubjectDelegation[]>`
      SELECT CASE WHEN manager_employee_id = ${employeeId} THEN 'manager' ELSE 'delegate' END AS role,
             start_date::text AS "startDate", end_date::text AS "endDate", reason
      FROM approval_delegations
      WHERE (manager_employee_id = ${employeeId} OR delegate_employee_id = ${employeeId})
        AND organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY start_date, id
    `;
  }

  /** Departments and groups the person leads. */
  async leadRoles(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectLeadRole[]> {
    const org = tx.__tenantContext.organizationId;
    return tx<DataSubjectLeadRole[]>`
      SELECT 'department' AS kind, name FROM departments
      WHERE lead_employee_id = ${employeeId} AND organization_id = ${org}
      UNION ALL
      SELECT 'group' AS kind, name FROM org_groups
      WHERE lead_employee_id = ${employeeId} AND organization_id = ${org}
      ORDER BY kind, name
    `;
  }
}

const accountSections = new DsrAccountSections();
const workSections = new DsrWorkSections();

/** Every category the two section readers produce, read in parallel. */
export async function readDsrSections(
  tx: TenantTx,
  subject: { employeeId: string; userId: string | null; emails: string[] },
) {
  const { employeeId, userId } = subject;
  // Invitations are matched on the work email and the login email.
  const account = await accountSections.account(tx, userId);
  const emails = account ? [...subject.emails, account.email] : subject.emails;
  const [
    accessTokens,
    ssoIdentities,
    invitations,
    documents,
    documentAcknowledgements,
    schedules,
    leavePolicyAssignments,
    shiftAssignments,
    shiftSwaps,
    timeBankRecords,
    timesheetClosures,
    approvalDelegations,
    leadRoles,
  ] = await Promise.all([
    accountSections.accessTokens(tx, userId),
    accountSections.ssoIdentities(tx, userId),
    accountSections.invitations(tx, emails),
    accountSections.documents(tx, employeeId),
    accountSections.acknowledgements(tx, employeeId),
    workSections.schedules(tx, employeeId),
    workSections.leavePolicyAssignments(tx, employeeId),
    workSections.shiftAssignments(tx, employeeId),
    workSections.shiftSwaps(tx, employeeId),
    workSections.timeBankRecords(tx, employeeId),
    workSections.timesheetClosures(tx, employeeId),
    workSections.approvalDelegations(tx, employeeId),
    workSections.leadRoles(tx, employeeId),
  ]);
  return {
    account,
    accessTokens,
    ssoIdentities,
    invitations,
    documents,
    documentAcknowledgements,
    schedules,
    leavePolicyAssignments,
    shiftAssignments,
    shiftSwaps,
    timeBankRecords,
    timesheetClosures,
    approvalDelegations,
    leadRoles,
  };
}

export type DsrSectionsDump = Awaited<ReturnType<typeof readDsrSections>>;
