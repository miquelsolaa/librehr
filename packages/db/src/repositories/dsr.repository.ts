import type { TenantTx } from "../with-tenant.js";
import { openColumn } from "../crypto/encrypted-columns.js";
import {
  EmployeeRepository,
  type EmployeeProfile,
} from "./employee.repository.js";
import { LeaveRepository } from "./leave.repository.js";
import { TimeRepository } from "./time.repository.js";
import { EmployeeMembershipRepository } from "./employee-membership.repository.js";
import { NotificationRepository } from "./notification.repository.js";
import { TimeCorrectionRepository } from "./time-correction.repository.js";
import { EmploymentHistoryRepository } from "./employment-history.repository.js";
import { CustomFieldRepository } from "./custom-field.repository.js";
import { EmergencyContactRepository } from "./emergency-contact.repository.js";
import { AuditRepository } from "./audit.repository.js";
import { readDsrSections, type DsrSectionsDump } from "./dsr-work-sections.js";
import type {
  DataSubjectAuditEntry,
  DataSubjectChecklistTask,
  DataSubjectCustomField,
  DataSubjectEmergencyContact,
  DataSubjectEmploymentPeriod,
  DataSubjectNotification,
  DataSubjectTimeCorrection,
} from "./dsr-subject-types.js";
export * from "./dsr-subject-types.js";

/**
 * ADM-004 export. Every table column that holds data about a person is
 * classified as exported here or deliberately left out in dsr-coverage.ts
 * (checked by dsr-coverage.int.test.ts).
 */
export interface DataSubjectExportDump extends DsrSectionsDump {
  exportedAt: string;
  employee: DataSubjectEmployee;
  leaveSummary: {
    balance: unknown;
    ledgerEntries: unknown[];
    requests: unknown[];
  };
  timeRecords: unknown[];
  /** ORG-007: secondary memberships, current and past. */
  memberships: DataSubjectMembership[];
  /** In-app notifications addressed to the person's user account. */
  notifications: DataSubjectNotification[];
  /** Checklist tasks about the person, or assigned to them. */
  checklistTasks: DataSubjectChecklistTask[];
  /** Time correction requests the person submitted. */
  timeCorrections: DataSubjectTimeCorrection[];
  /** Employment periods (contract history), current and past. */
  employmentPeriods: DataSubjectEmploymentPeriod[];
  customFields: DataSubjectCustomField[];
  emergencyContacts: DataSubjectEmergencyContact[];
  /** Audit entries whose subject is the person. Identifiers of others are removed. */
  auditEntries: DataSubjectAuditEntry[];
}

/** A membership without the ids of the people who recorded or ended it. */
export interface DataSubjectMembership {
  id: string;
  targetType: string;
  targetName: string;
  role: string | null;
  allocationPercent: number | null;
  startDate: string;
  endDate: string | null;
  endReason: string | null;
}

/**
 * The employee record as the data subject sees it: sensitive fields decrypted
 * (it is their own data, GDPR art. 15), and no ciphertext, key material or
 * credential hashes.
 */
export type DataSubjectEmployee = Omit<
  EmployeeProfile,
  | "nationalIdEncrypted"
  | "ibanEncrypted"
  | "pinHash"
  | "pinSalt"
  | "hasNationalId"
  | "hasIban"
> & {
  nationalId: string | null;
  iban: string | null;
};

/** Decrypts the envelope-encrypted fields and drops every secret column. */
export function toDataSubjectEmployee(
  employee: EmployeeProfile,
): DataSubjectEmployee {
  const {
    nationalIdEncrypted,
    ibanEncrypted,
    pinHash: _pinHash,
    pinSalt: _pinSalt,
    hasNationalId: _hasNationalId,
    hasIban: _hasIban,
    ...rest
  } = employee;
  return {
    ...rest,
    nationalId: nationalIdEncrypted
      ? openColumn(nationalIdEncrypted, {
          table: "employees",
          column: "national_id_encrypted",
          organizationId: employee.organizationId,
          rowId: employee.id,
        })
      : null,
    iban: ibanEncrypted
      ? openColumn(ibanEncrypted, {
          table: "employees",
          column: "iban_encrypted",
          organizationId: employee.organizationId,
          rowId: employee.id,
        })
      : null,
  };
}

/**
 * Aggregates all personal data, contracts, leave history, time records, and documents
 * for a data subject request under GDPR Art. 15 / 20 (ADM-004).
 */
export class DsrRepository {
  private empRepo = new EmployeeRepository();
  private leaveRepo = new LeaveRepository();
  private timeRepo = new TimeRepository();
  private membershipRepo = new EmployeeMembershipRepository();
  private notificationRepo = new NotificationRepository();
  private timeCorrectionRepo = new TimeCorrectionRepository();
  private employmentRepo = new EmploymentHistoryRepository();
  private customFieldRepo = new CustomFieldRepository();
  private emergencyRepo = new EmergencyContactRepository();
  private auditRepo = new AuditRepository();

  /**
   * Tasks of the checklists about the employee, plus tasks assigned to them
   * in someone else's checklist. The assignee's checklist is in the same
   * tenant, so RLS and the organization filter both apply.
   */
  private async checklistTasksFor(
    tx: TenantTx,
    employeeId: string,
  ): Promise<
    {
      instanceTitle: string;
      instanceType: string;
      instanceStatus: string;
      title: string;
      description: string | null;
      assignedRole: string;
      dueDate: string;
      isCompleted: boolean;
      completedAt: Date | null;
    }[]
  > {
    return tx<
      {
        instanceTitle: string;
        instanceType: string;
        instanceStatus: string;
        title: string;
        description: string | null;
        assignedRole: string;
        dueDate: string;
        isCompleted: boolean;
        completedAt: Date | null;
      }[]
    >`
      SELECT i.title as "instanceTitle", i.type as "instanceType",
             i.status as "instanceStatus", t.title, t.description,
             t.assigned_role as "assignedRole", t.due_date::text as "dueDate",
             t.is_completed as "isCompleted", t.completed_at as "completedAt"
      FROM checklist_tasks t
      JOIN checklist_instances i ON i.id = t.instance_id
      WHERE (i.employee_id = ${employeeId} OR t.assignee_employee_id = ${employeeId})
        AND t.organization_id = ${tx.__tenantContext.organizationId}
      ORDER BY t.due_date ASC, t.id ASC
    `;
  }

  async exportEmployeeData(
    tx: TenantTx,
    employeeId: string,
  ): Promise<DataSubjectExportDump | null> {
    const employee = await this.empRepo.findById(tx, employeeId);
    if (!employee) return null;

    const [
      balance,
      ledgerEntries,
      leaveRequests,
      timeEvents,
      sections,
      memberships,
      notifications,
      checklistTasks,
      corrections,
      employmentPeriods,
      customValues,
      emergencyContacts,
      auditRows,
    ] = await Promise.all([
      this.leaveRepo.calculateBalance(tx, employeeId),
      this.leaveRepo.getLedgerEntries(tx, employeeId),
      this.leaveRepo.getLeaveRequests(tx, { employeeId }),
      this.timeRepo.getEventsForEmployee(tx, employeeId),
      readDsrSections(tx, {
        employeeId,
        userId: employee.userId,
        emails: employee.email ? [employee.email] : [],
      }),
      this.membershipRepo.listForEmployee(tx, employeeId),
      employee.userId
        ? this.notificationRepo.listAllForUser(tx, employee.userId)
        : Promise.resolve([]),
      this.checklistTasksFor(tx, employeeId),
      this.timeCorrectionRepo.list(tx, { employeeId }),
      this.employmentRepo.list(tx, employeeId),
      this.customFieldRepo.findValuesByEmployee(tx, employeeId),
      this.emergencyRepo.findByEmployeeId(tx, employeeId),
      this.auditRepo.listAboutSubject(tx, {
        employeeId,
        userId: employee.userId,
      }),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      employee: toDataSubjectEmployee(employee),
      leaveSummary: {
        balance,
        ledgerEntries,
        requests: leaveRequests,
      },
      timeRecords: timeEvents,
      ...sections,
      memberships: memberships.map((m) => ({
        id: m.id,
        targetType: m.targetType,
        targetName: m.targetName,
        role: m.role,
        allocationPercent: m.allocationPercent,
        startDate: m.startDate,
        endDate: m.endDate,
        endReason: m.endReason,
      })),
      notifications: notifications.map((n) => ({
        title: n.title,
        body: n.body,
        category: n.category,
        link: n.link,
        read: n.read,
        createdAt: n.createdAt.toISOString(),
      })),
      checklistTasks: checklistTasks.map((t) => ({
        checklistTitle: t.instanceTitle,
        checklistType: t.instanceType,
        checklistStatus: t.instanceStatus,
        title: t.title,
        description: t.description,
        assignedRole: t.assignedRole,
        dueDate: t.dueDate,
        isCompleted: t.isCompleted,
        completedAt: t.completedAt?.toISOString() ?? null,
      })),
      timeCorrections: corrections.map((c) => ({
        id: c.id,
        refEventId: c.refEventId,
        proposedEventType: c.proposedEventType,
        proposedOccurredAt: c.proposedOccurredAt.toISOString(),
        reason: c.reason,
        status: c.status,
        decidedAt: c.decidedAt?.toISOString() ?? null,
        decisionReason: c.decisionReason,
        createdAt: c.createdAt.toISOString(),
      })),
      employmentPeriods: employmentPeriods.map((p) => ({
        jobTitle: p.jobTitle,
        employmentType: p.employmentType,
        workingHoursPerWeek: p.workingHoursPerWeek,
        startDate: p.startDate,
        endDate: p.endDate,
      })),
      customFields: customValues.map((v) => ({
        name: v.fieldName ?? "",
        code: v.fieldCode ?? "",
        fieldType: v.fieldType ?? "",
        value: v.value,
      })),
      emergencyContacts: emergencyContacts.map((c) => ({
        fullName: c.fullName,
        relationship: c.relationship,
        phonePrimary: c.phonePrimary,
        phoneSecondary: c.phoneSecondary,
        isPrimary: c.isPrimary,
      })),
      auditEntries: auditRows.map((a) => ({
        action: a.action,
        resourceType: a.resourceType,
        occurredAt: a.createdAt.toISOString(),
        actor:
          a.actorId === null
            ? "system"
            : a.actorId === employee.userId
              ? "self"
              : "other",
      })),
    };
  }
}
