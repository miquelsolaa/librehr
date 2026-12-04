import {
  DepartmentRepository,
  EmployeeRepository,
  LocationRepository,
  type LocationRow,
  ShiftRepository,
  type TenantTx,
} from "@librehr/db";
import { NotFoundError } from "../errors/index.js";

const departments = new DepartmentRepository();
const employees = new EmployeeRepository();
const locations = new LocationRepository();
const shifts = new ShiftRepository();

/*
 * AGENTS.md section 5 (Tenancy): an id taken from a request body must belong
 * to the caller's tenant. Plain foreign keys ignore RLS and some columns have
 * no foreign key at all, so the database alone would accept another tenant's
 * id. Each helper loads the row through the RLS-scoped repository and throws
 * the same 404 for a foreign id as for one that does not exist anywhere, so
 * the response is no existence oracle. The id is never logged or echoed.
 */

export async function requireDepartmentInTenant(
  tx: TenantTx,
  departmentId: string,
): Promise<void> {
  if (!(await departments.findById(tx, departmentId)))
    throw new NotFoundError({
      code: "DEPARTMENT_NOT_FOUND",
      detail: "Department not found",
    });
}

/** Returns the location so callers that need its fields skip a re-read. */
export async function requireLocationInTenant(
  tx: TenantTx,
  locationId: string,
): Promise<LocationRow> {
  const location = await locations.findById(tx, locationId);
  if (!location)
    throw new NotFoundError({
      code: "LOCATION_NOT_FOUND",
      detail: "Location not found",
    });
  return location;
}

/**
 * `code` and `detail` name the role the id plays in the request (for
 * example MANAGER_NOT_FOUND for an employee's manager).
 */
export async function requireEmployeeInTenant(
  tx: TenantTx,
  employeeId: string,
  options: { code: string; detail: string } = {
    code: "EMPLOYEE_NOT_FOUND",
    detail: "Employee not found",
  },
): Promise<void> {
  if (!(await employees.findById(tx, employeeId)))
    throw new NotFoundError(options);
}

/**
 * Checks a batch of shift template ids (for example every step of a
 * rotational pattern) with one RLS-scoped read.
 */
export async function requireShiftTemplatesInTenant(
  tx: TenantTx,
  shiftTemplateIds: readonly string[],
): Promise<void> {
  if (shiftTemplateIds.length === 0) return;
  const visible = new Set(
    (await shifts.getShiftTemplates(tx)).map((template) => template.id),
  );
  if (shiftTemplateIds.some((id) => !visible.has(id)))
    throw new NotFoundError({
      code: "SHIFT_TEMPLATE_NOT_FOUND",
      detail: "Shift template not found",
    });
}
