import type { DocumentVisibility } from "@librehr/db";
import {
  can,
  employeeIdsInScope,
  permissionScope,
  type PolicyUserContext,
} from "./can.js";

/**
 * Roles that may open other people's payslips. DOC-003 names the payroll role
 * only, but no Payroll role exists yet (ADM-001 lists it for later), so the
 * product decision is that Owner/HR Admin, both the built-in `admin` role
 * today, may open them too. Managers and auditors may not. Every open is
 * audited by the download route (ADM-002).
 */
const PAYSLIP_READER_ROLES: ReadonlySet<string> = new Set(["admin", "payroll"]);

/** The access-relevant fields of a document row. */
export interface DocumentAccessFields {
  organizationId: string;
  employeeId: string | null;
  category: string;
  audienceType: string;
  targetDepartmentId: string | null;
  targetLocationId: string | null;
}

/**
 * Whether a company-wide document targets the caller (DOC-002). A department
 * audience matches the primary department and, per ORG-007, departments the
 * caller has an active secondary membership in.
 */
export function isInDocumentAudience(
  ctx: PolicyUserContext,
  doc: DocumentAccessFields,
): boolean {
  if (doc.organizationId !== ctx.organizationId || doc.employeeId !== null) {
    return false;
  }
  switch (doc.audienceType) {
    case "company":
      return true;
    case "department": {
      // ORG-007 (ADR 0008 D5): active secondary departments count too.
      const target = doc.targetDepartmentId;
      const mine =
        ctx.departmentIds ?? (ctx.departmentId ? [ctx.departmentId] : []);
      return target !== null && mine.includes(target);
    }
    case "location":
      return Boolean(ctx.locationId) && ctx.locationId === doc.targetLocationId;
    default:
      return false;
  }
}

/**
 * Whether a document appears in listings. Same as content access, except that
 * HR/admin (organization-scoped `document.write`) also see payslip metadata so
 * they can manage uploads; opening a payslip still follows canReadDocument.
 */
export function canListDocument(
  ctx: PolicyUserContext,
  doc: DocumentAccessFields,
): boolean {
  if (canReadDocument(ctx, doc)) return true;
  return (
    doc.organizationId === ctx.organizationId &&
    permissionScope(ctx, "document.write") === "organization"
  );
}

/**
 * {@link canListDocument} as a filter the list query applies, so rows the
 * caller may not see are never read. It must stay equivalent to
 * canListDocument: the list route still checks every returned row with it,
 * and documents-list-visibility.int.test.ts compares the two.
 */
export function documentListVisibility(
  ctx: PolicyUserContext,
): "all" | DocumentVisibility {
  // HR/admin manage uploads, so they list everything (payslips included).
  if (permissionScope(ctx, "document.write") === "organization") return "all";
  const own = ctx.employeeId ? [ctx.employeeId] : [];
  const personal = employeeIdsInScope(ctx, "document.read");
  return {
    payslipsOf: PAYSLIP_READER_ROLES.has(ctx.role) ? "all" : own,
    personalOf: personal,
    companyWide:
      permissionScope(ctx, "document.read") === "organization"
        ? "all"
        : {
            // ORG-007: the primary department and active secondary ones.
            departmentIds:
              ctx.departmentIds ?? (ctx.departmentId ? [ctx.departmentId] : []),
            locationId: ctx.locationId ?? null,
          },
  };
}

/**
 * DOC-003 read access to a document's content:
 * - payslips: the employee they belong to, HR/admin and the payroll role;
 * - personal documents: per `document.read` scope (employees and managers
 *   their own, HR/admin the organization). No document type currently lets
 *   managers open their reports' documents, so they are denied;
 * - company-wide documents: their audience, plus organization-scoped readers.
 * Personal documents are checked against the owner's employee id only, so a
 * reports-scoped `document.read` would fail closed until it is needed.
 */
export function canReadDocument(
  ctx: PolicyUserContext,
  doc: DocumentAccessFields,
): boolean {
  if (doc.organizationId !== ctx.organizationId) return false;
  const isOwner = doc.employeeId !== null && doc.employeeId === ctx.employeeId;
  if (doc.category === "payslips") {
    return isOwner || PAYSLIP_READER_ROLES.has(ctx.role);
  }
  if (doc.employeeId === null) {
    return (
      permissionScope(ctx, "document.read") === "organization" ||
      isInDocumentAudience(ctx, doc)
    );
  }
  return can(ctx, "document.read", {
    organizationId: doc.organizationId,
    employeeId: doc.employeeId,
  });
}
