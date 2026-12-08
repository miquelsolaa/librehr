/** D-16 (PRIV-6): record shapes of the categories added to the DSR export. */

export interface DataSubjectNotification {
  title: string;
  body: string;
  category: string;
  link: string | null;
  read: boolean;
  createdAt: string;
}

export interface DataSubjectChecklistTask {
  checklistTitle: string;
  checklistType: string;
  checklistStatus: string;
  title: string;
  description: string | null;
  assignedRole: string;
  dueDate: string;
  isCompleted: boolean;
  completedAt: string | null;
}

/** A correction request with the approver removed (another person's id and name). */
export interface DataSubjectTimeCorrection {
  id: string;
  refEventId: string | null;
  proposedEventType: string;
  proposedOccurredAt: string;
  reason: string;
  status: string;
  decidedAt: string | null;
  decisionReason: string | null;
  createdAt: string;
}

export interface DataSubjectEmploymentPeriod {
  jobTitle: string;
  employmentType: string;
  workingHoursPerWeek: number;
  startDate: string;
  endDate: string | null;
}

export interface DataSubjectCustomField {
  name: string;
  code: string;
  fieldType: string;
  value: string | null;
}

export interface DataSubjectEmergencyContact {
  fullName: string;
  relationship: string;
  phonePrimary: string;
  phoneSecondary: string | null;
  isPrimary: boolean;
}

/**
 * An audit entry about the person. Who acted is reduced to "self", "other" or
 * "system": other people's ids, the details, metadata and network data are
 * not exported.
 */
export interface DataSubjectAuditEntry {
  action: string;
  resourceType: string;
  occurredAt: string;
  actor: "self" | "other" | "system";
}
