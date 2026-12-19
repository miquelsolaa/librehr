// Repositories and settings the employee route modules share (split from
// employees.ts so each concern can register its routes in its own file).
import type { Sql } from "postgres";
import type {
  AccessRevocationRepository,
  AuditRepository,
  EmergencyContactRepository,
  EmployeeMembershipRepository,
  EmployeeRepository,
  SsoRepository,
} from "@librehr/db";

export const MANAGER_NOT_FOUND = {
  code: "MANAGER_NOT_FOUND",
  detail: "Manager not found",
};

export interface EmployeeRoutesContext {
  sql: Sql;
  trustProxy: number;
  employeeRepo: EmployeeRepository;
  auditRepo: AuditRepository;
  emergencyRepo: EmergencyContactRepository;
  accessRevocationRepo: AccessRevocationRepository;
  membershipRepo: EmployeeMembershipRepository;
  ssoRepo: SsoRepository;
}
