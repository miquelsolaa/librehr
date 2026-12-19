// Write paths of employees: create, update, terminate, self-service and the
// decryption of sensitive fields (EMP-004).
import crypto from "node:crypto";
import type { TenantTx } from "../with-tenant.js";
import { openColumn, sealColumn } from "../crypto/encrypted-columns.js";
import { findEmployeeById } from "./employee-profile-queries.js";
import type {
  CreateEmployeeData,
  EmployeeProfile,
  EmployeeRow,
  UpdateEmployeeData,
} from "./employee-types.js";

/** The envelope-encrypted columns of employees (EMP-004). */
type SensitiveColumn = "national_id_encrypted" | "iban_encrypted";

export async function createEmployee(
  tx: TenantTx,
  data: CreateEmployeeData,
): Promise<EmployeeProfile> {
  // The id is chosen here so the encrypted fields can be bound to the row
  // (AAD) before it exists.
  const id = crypto.randomUUID();
  const organizationId = tx.__tenantContext.organizationId;
  const seal = (
    column: SensitiveColumn,
    value: string | null | undefined,
  ): string | null =>
    value
      ? sealColumn(value, {
          table: "employees",
          column,
          organizationId,
          rowId: id,
        })
      : null;
  const nationalIdEncrypted = seal("national_id_encrypted", data.nationalId);
  const ibanEncrypted = seal("iban_encrypted", data.iban);

  const inserted = await tx<EmployeeRow[]>`
    INSERT INTO employees (
      id, user_id, department_id, manager_id, location_id,
      first_name, last_name, preferred_name, email,
      phone, address, birth_date, status,
      national_id_encrypted, iban_encrypted
    ) VALUES (
      ${id},
      ${data.userId ?? null},
      ${data.departmentId ?? null},
      ${data.managerId ?? null},
      ${data.locationId ?? null},
      ${data.firstName},
      ${data.lastName},
      ${data.preferredName ?? null},
      ${data.email},
      ${data.phone ?? null},
      ${data.address ?? null},
      ${data.birthDate ?? null},
      ${data.status ?? "active"},
      ${nationalIdEncrypted},
      ${ibanEncrypted}
    )
    RETURNING id, organization_id as "organizationId", user_id as "userId",
              department_id as "departmentId", manager_id as "managerId", location_id as "locationId",
              first_name as "firstName", last_name as "lastName",
              preferred_name as "preferredName", email, phone, address,
              birth_date::text as "birthDate", status,
              termination_date::text as "terminationDate", termination_reason as "terminationReason",
              national_id_encrypted as "nationalIdEncrypted", iban_encrypted as "ibanEncrypted",
              created_at as "createdAt", updated_at as "updatedAt"
  `;

  const emp = inserted[0]!;

  if (data.jobTitle) {
    const employmentType = data.employmentType ?? "indefinido";
    // Without an explicit start date the employment starts "today" in the
    // employee's location (else organization) time zone, never the UTC date.
    await tx`
      INSERT INTO employments (
        employee_id, job_title, employment_type, working_hours_per_week,
        start_date
      )
      SELECT
        ${emp.id},
        ${data.jobTitle},
        ${employmentType},
        ${data.workingHoursPerWeek ?? 40},
        COALESCE(
          ${data.startDate ?? null}::date,
          (now() AT TIME ZONE COALESCE(l.timezone, o.timezone))::date
        )
      FROM organizations o
      LEFT JOIN locations l
        ON l.id = ${emp.locationId ?? null}::uuid AND l.organization_id = o.id
      WHERE o.id = ${emp.organizationId}
    `;
  }

  const full = await findEmployeeById(tx, emp.id);
  return full!;
}

/** Never writes `status`: that changes only through `terminate`. */
export async function updateEmployee(
  tx: TenantTx,
  id: string,
  data: UpdateEmployeeData,
): Promise<EmployeeProfile> {
  const updates: Record<string, unknown> = {};

  if (data.firstName !== undefined) updates["first_name"] = data.firstName;
  if (data.lastName !== undefined) updates["last_name"] = data.lastName;
  if (data.preferredName !== undefined)
    updates["preferred_name"] = data.preferredName;
  if (data.email !== undefined) updates["email"] = data.email;
  if (data.phone !== undefined) updates["phone"] = data.phone;
  if (data.address !== undefined) updates["address"] = data.address;
  if (data.birthDate !== undefined) updates["birth_date"] = data.birthDate;
  if (data.departmentId !== undefined)
    updates["department_id"] = data.departmentId;
  if (data.managerId !== undefined) updates["manager_id"] = data.managerId;
  if (data.locationId !== undefined) updates["location_id"] = data.locationId;
  const organizationId = tx.__tenantContext.organizationId;
  for (const [column, value] of [
    ["national_id_encrypted", data.nationalId],
    ["iban_encrypted", data.iban],
  ] as const) {
    if (value === undefined) continue;
    if (!value) {
      updates[column] = null;
      continue;
    }
    // RLS limits the UPDATE to the tenant's rows, so this is the row's.
    updates[column] = sealColumn(value, {
      table: "employees",
      column,
      organizationId,
      rowId: id,
    });
  }

  if (Object.keys(updates).length > 0) {
    await tx`
      UPDATE employees
      SET ${tx(updates)}, updated_at = now()
      WHERE id = ${id}
    `;
  }

  const full = await findEmployeeById(tx, id);
  return full!;
}

export async function terminateEmployee(
  tx: TenantTx,
  id: string,
  data: { terminationDate: string; terminationReason: string },
): Promise<EmployeeProfile> {
  await tx`
    UPDATE employees
    SET status = 'terminated',
        termination_date = ${data.terminationDate},
        termination_reason = ${data.terminationReason},
        updated_at = now()
    WHERE id = ${id}
  `;

  const full = await findEmployeeById(tx, id);
  return full!;
}

export async function revealSensitiveField(
  tx: TenantTx,
  id: string,
  field: "nationalId" | "iban",
): Promise<string | null> {
  type Stored = { val: string | null; organizationId: string }[];
  const rows =
    field === "nationalId"
      ? await tx<Stored>`
          SELECT national_id_encrypted as val,
                 organization_id as "organizationId"
          FROM employees
          WHERE id = ${id}
          LIMIT 1
        `
      : await tx<Stored>`
          SELECT iban_encrypted as val,
                 organization_id as "organizationId"
          FROM employees
          WHERE id = ${id}
          LIMIT 1
        `;

  const row = rows[0];
  if (!row?.val) return null;
  return openColumn(row.val, {
    table: "employees",
    column: field === "nationalId" ? "national_id_encrypted" : "iban_encrypted",
    organizationId: row.organizationId,
    rowId: id,
  });
}

export async function updateSelfService(
  tx: TenantTx,
  id: string,
  data: {
    preferredName?: string | null | undefined;
    phone?: string | null | undefined;
    address?: string | null | undefined;
  },
): Promise<EmployeeProfile | null> {
  const current = await findEmployeeById(tx, id);
  if (!current) return null;

  await tx`
    UPDATE employees
    SET preferred_name = ${data.preferredName !== undefined ? data.preferredName : current.preferredName},
        phone = ${data.phone !== undefined ? data.phone : current.phone},
        address = ${data.address !== undefined ? data.address : current.address},
        updated_at = now()
    WHERE id = ${id}
  `;

  return findEmployeeById(tx, id);
}
