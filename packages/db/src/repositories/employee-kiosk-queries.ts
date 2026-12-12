// TIM-010: kiosk PIN, badge and identifier lookups of employees.
import type { PendingQuery, Row } from "postgres";
import type { TenantTx } from "../with-tenant.js";
import type { EmployeeRow } from "./employee-types.js";

/** A WHERE fragment for the kiosk lookup steps. */
type Fragment = PendingQuery<Row[]>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function setKioskPin(
  tx: TenantTx,
  employeeId: string,
  pinHash: string,
  /** Only legacy SHA-256 hashes used a separate salt; scrypt hashes embed theirs. */
  pinSalt: string | null,
): Promise<void> {
  // The badge is left alone: it is assigned by HR/admin (setKioskBadge).
  await tx`
    UPDATE employees
    SET pin_hash = ${pinHash},
        pin_salt = ${pinSalt},
        updated_at = now()
    WHERE id = ${employeeId}
  `;
}

/** TIM-010: whether another employee of the tenant already holds `badgeId`. */
export async function isKioskBadgeTaken(
  tx: TenantTx,
  badgeId: string,
  exceptEmployeeId: string,
): Promise<boolean> {
  const rows = await tx`
    SELECT 1 FROM employees
    WHERE badge_id = ${badgeId} AND id <> ${exceptEmployeeId}
    LIMIT 1
  `;
  return rows.length > 0;
}

/** TIM-010: assigns (or with null, clears) an employee's kiosk badge. */
export async function setKioskBadge(
  tx: TenantTx,
  employeeId: string,
  badgeId: string | null,
): Promise<void> {
  await tx`
    UPDATE employees
    SET badge_id = ${badgeId},
        updated_at = now()
    WHERE id = ${employeeId}
  `;
}

/**
 * Replaces only the stored PIN hash, e.g. to upgrade a legacy SHA-256 hash
 * to scrypt after a successful kiosk login. Badge and other fields are kept.
 */
export async function upgradeKioskPinHash(
  tx: TenantTx,
  employeeId: string,
  pinHash: string,
): Promise<void> {
  await tx`
    UPDATE employees
    SET pin_hash = ${pinHash},
        pin_salt = NULL,
        updated_at = now()
    WHERE id = ${employeeId}
  `;
}

/**
 * TIM-010: the kiosk lookup. Tries the id, then the badge, then the email,
 * each as an exact match. A step that matches more than one active
 * employee fails closed (null) rather than picking one, so a duplicate
 * badge or a shared email can never sign someone in as a colleague.
 */
export async function findByIdentifier(
  tx: TenantTx,
  identifier: string,
): Promise<EmployeeRow | null> {
  const select = (where: Fragment) => tx<EmployeeRow[]>`
    SELECT id, organization_id as "organizationId", user_id as "userId",
           department_id as "departmentId", manager_id as "managerId",
           location_id as "locationId", first_name as "firstName",
           last_name as "lastName", preferred_name as "preferredName",
           email, phone, address, birth_date as "birthDate",
           status, termination_date as "terminationDate",
           termination_reason as "terminationReason",
           national_id_encrypted as "nationalIdEncrypted",
           iban_encrypted as "ibanEncrypted",
           pin_hash as "pinHash", pin_salt as "pinSalt", badge_id as "badgeId",
           created_at as "createdAt", updated_at as "updatedAt"
    FROM employees
    WHERE status != 'terminated' AND ${where}
    LIMIT 2
  `;
  const steps: Fragment[] = [];
  if (UUID_PATTERN.test(identifier)) {
    steps.push(tx`id = ${identifier}::uuid`);
  }
  steps.push(tx`badge_id = ${identifier}`);
  steps.push(tx`LOWER(email) = LOWER(${identifier})`);
  for (const where of steps) {
    const rows = await select(where);
    if (rows.length > 1) return null;
    if (rows[0]) return rows[0];
  }
  return null;
}
