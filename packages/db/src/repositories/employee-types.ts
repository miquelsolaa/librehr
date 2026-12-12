// Row and input types of the employee repository, apart from its queries so
// the query modules can share them.
import type { OrgGroupKind } from "./org-group.repository.js";

export interface EmployeeRow {
  id: string;
  organizationId: string;
  userId: string | null;
  departmentId: string | null;
  managerId: string | null;
  locationId: string | null;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  email: string;
  phone: string | null;
  address: string | null;
  birthDate: string | null;
  status: string;
  terminationDate: string | null;
  terminationReason: string | null;
  nationalIdEncrypted: string | null;
  ibanEncrypted: string | null;
  pinHash: string | null;
  pinSalt: string | null;
  badgeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmployeeListItem {
  id: string;
  firstName: string;
  lastName: string;
  preferredName: string | null;
  email: string;
  status: string;
  departmentName: string | null;
  locationName: string | null;
  jobTitle: string | null;
  managerName: string | null;
  /** ORG-007: secondary memberships active on `asOf`; empty without it. */
  secondaryMemberships: DirectoryMembershipRow[];
}

/** ORG-007: a secondary membership as the directory shows it. */
export interface DirectoryMembershipRow {
  type: "department" | OrgGroupKind;
  /** The department or group id. */
  id: string;
  name: string;
  allocationPercent: number | null;
}

export interface EmployeeProfile extends EmployeeRow {
  departmentName: string | null;
  locationName: string | null;
  managerName: string | null;
  jobTitle: string | null;
  employmentType: string | null;
  workingHoursPerWeek: number | null;
  startDate: string | null;
  hasNationalId: boolean;
  hasIban: boolean;
}

export interface ListEmployeesFilters {
  search?: string | undefined;
  departmentId?: string | undefined;
  /** ORG-007: members of this group on `asOf`. */
  groupId?: string | undefined;
  /**
   * ORG-007: "any" also matches departmentId against secondary memberships
   * active on `asOf`. Default "primary" (the primary department only).
   */
  membership?: "primary" | "any" | undefined;
  /**
   * The business date (organization time zone) memberships are read on.
   * Without it, groupId and "any" match no membership.
   */
  asOf?: string | undefined;
  locationId?: string | undefined;
  status?: string | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface CreateEmployeeData {
  userId?: string | null | undefined;
  departmentId?: string | null | undefined;
  managerId?: string | null | undefined;
  locationId?: string | null | undefined;
  firstName: string;
  lastName: string;
  preferredName?: string | null | undefined;
  email: string;
  phone?: string | null | undefined;
  address?: string | null | undefined;
  birthDate?: string | null | undefined;
  status?: string | undefined;
  nationalId?: string | null | undefined;
  iban?: string | null | undefined;
  jobTitle?: string | undefined;
  employmentType?: string | undefined;
  workingHoursPerWeek?: number | undefined;
  startDate?: string | undefined;
}

export interface UpdateEmployeeData {
  departmentId?: string | null | undefined;
  managerId?: string | null | undefined;
  locationId?: string | null | undefined;
  firstName?: string | undefined;
  lastName?: string | undefined;
  preferredName?: string | null | undefined;
  email?: string | undefined;
  phone?: string | null | undefined;
  address?: string | null | undefined;
  birthDate?: string | null | undefined;
  nationalId?: string | null | undefined;
  iban?: string | null | undefined;
}

/** Scope fields and display name of an employee listed for an export. */
export interface EmployedDuringRow {
  id: string;
  organizationId: string;
  userId: string | null;
  departmentId: string | null;
  managerId: string | null;
  locationId: string | null;
  firstName: string;
  lastName: string;
}

export interface EmployeePolicyIdentity {
  employeeId: string;
  departmentId: string | null;
  locationId: string | null;
  /** Employee ids of direct reports. */
  reports: string[];
}
