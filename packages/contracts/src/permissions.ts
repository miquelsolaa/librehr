export const Scopes = [
  "self",
  "reports",
  "department",
  "location",
  "organization",
] as const;
export type Scope = (typeof Scopes)[number];

export const Permissions = [
  "org.read",
  "org.write",
  "employee.read",
  "employee.write",
  "employee.read_sensitive",
  "leave.request.create",
  "leave.request.read",
  "leave.request.approve",
  "time.clock",
  "time.record.read",
  "time.record.correct",
  // TIM-010: operate a shared kiosk that clocks other employees in by PIN.
  "time.kiosk",
  // TIM-004: close or reopen a month's timesheets (snapshot of totals).
  "time.period.close",
  "document.read",
  "document.write",
  "audit.read",
] as const;

export type Permission = (typeof Permissions)[number];

export interface ScopedPermission {
  permission: Permission;
  scope: Scope;
}

export const ROLE_PERMISSIONS: Record<string, readonly ScopedPermission[]> = {
  admin: [
    { permission: "org.read", scope: "organization" },
    { permission: "org.write", scope: "organization" },
    { permission: "employee.read", scope: "organization" },
    { permission: "employee.write", scope: "organization" },
    { permission: "employee.read_sensitive", scope: "organization" },
    { permission: "leave.request.create", scope: "organization" },
    { permission: "leave.request.read", scope: "organization" },
    { permission: "leave.request.approve", scope: "organization" },
    { permission: "time.clock", scope: "self" },
    { permission: "time.record.read", scope: "organization" },
    { permission: "time.record.correct", scope: "organization" },
    { permission: "time.kiosk", scope: "organization" },
    { permission: "time.period.close", scope: "organization" },
    { permission: "document.read", scope: "organization" },
    { permission: "document.write", scope: "organization" },
    { permission: "audit.read", scope: "organization" },
  ],
  manager: [
    { permission: "org.read", scope: "organization" },
    { permission: "employee.read", scope: "reports" },
    { permission: "leave.request.create", scope: "self" },
    { permission: "leave.request.read", scope: "reports" },
    { permission: "leave.request.approve", scope: "reports" },
    { permission: "time.clock", scope: "self" },
    { permission: "time.record.read", scope: "reports" },
    { permission: "time.record.correct", scope: "reports" },
    { permission: "document.read", scope: "self" },
  ],
  employee: [
    { permission: "org.read", scope: "organization" },
    { permission: "employee.read", scope: "self" },
    { permission: "leave.request.create", scope: "self" },
    { permission: "leave.request.read", scope: "self" },
    { permission: "time.clock", scope: "self" },
    { permission: "time.record.read", scope: "self" },
    { permission: "document.read", scope: "self" },
  ],
  auditor: [
    { permission: "org.read", scope: "organization" },
    { permission: "time.record.read", scope: "organization" },
    { permission: "audit.read", scope: "organization" },
  ],
  // TIM-010, ADR 0005: a shared kiosk device. It may submit identifier + PIN
  // punches and nothing else, so an unattended tablet holds no HR access.
  kiosk: [{ permission: "time.kiosk", scope: "organization" }],
};

/**
 * Roles that belong to a device account, not to a person (ADR 0005). The API
 * refuses every route but the device's own for them, whatever a route's own
 * checks are, so a route that only requires a session stays closed.
 */
export const DEVICE_ROLES: readonly string[] = ["kiosk"];

/** Whether `role` is a device role ({@link DEVICE_ROLES}). */
export function isDeviceRole(role: string | null | undefined): boolean {
  return typeof role === "string" && DEVICE_ROLES.includes(role);
}

/**
 * Roles whose members are not employed by the organization: auditors
 * (TIM-008) and kiosk devices (TIM-010). They get no employee record, so
 * they never count as headcount or appear in time exports, and their access
 * always has an end date.
 */
export const NON_EMPLOYEE_ROLES: readonly string[] = ["auditor", "kiosk"];

/** Whether accepting an invitation for `role` creates an employee record. */
export function roleHasEmployeeRecord(role: string): boolean {
  return !NON_EMPLOYEE_ROLES.includes(role);
}
