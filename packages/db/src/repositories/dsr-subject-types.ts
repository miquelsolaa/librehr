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

/** Audit finding 36: the categories below complete the ADM-004 export. */

export interface DataSubjectAccount {
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  /** Role in this organization, null without a membership. */
  role: string | null;
  accessExpiresAt: string | null;
}

export interface DataSubjectAccessToken {
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface DataSubjectSsoIdentity {
  issuer: string;
  subject: string;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface DataSubjectInvitation {
  role: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  accessExpiresAt: string | null;
}

export interface DataSubjectDocumentVersion {
  versionNumber: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string | null;
  createdAt: string;
}

/** A document with every stored version; files are downloaded separately. */
export interface DataSubjectDocument {
  id: string;
  title: string;
  category: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  versions: DataSubjectDocumentVersion[];
}

export interface DataSubjectAcknowledgement {
  documentTitle: string;
  acknowledgedAt: string;
}

export interface DataSubjectSchedule {
  scheduleName: string;
  type: string;
  weeklyHours: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface DataSubjectPolicyAssignment {
  policyName: string;
  effectiveFrom: string;
}

export interface DataSubjectShiftAssignment {
  date: string;
  /** Null for an assignment without a shift template. */
  shiftName: string | null;
  startTime: string | null;
  endTime: string | null;
  status: string;
  notes: string | null;
}

/** A shift swap; the other employee is not named. */
export interface DataSubjectShiftSwap {
  role: "requester" | "target";
  requesterDate: string;
  targetDate: string;
  reason: string | null;
  status: string;
  decidedAt: string | null;
  createdAt: string;
}

export interface DataSubjectTimeBankRecord {
  referenceDate: string;
  type: string;
  minutes: number;
  notes: string | null;
  createdAt: string;
}

export interface DataSubjectTimesheetClosure {
  periodStart: string;
  periodEnd: string;
  action: string;
  reason: string | null;
  timeZone: string | null;
  totals: unknown;
  createdAt: string;
}

/** An approval delegation; the other party is not named. */
export interface DataSubjectDelegation {
  role: "manager" | "delegate";
  startDate: string;
  endDate: string;
  reason: string | null;
}

export interface DataSubjectLeadRole {
  kind: "department" | "group";
  name: string;
}
