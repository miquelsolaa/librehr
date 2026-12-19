import { z } from "zod";
import { WeeklyContractHoursSchema } from "./employment-history.js";
import { MembershipTargetTypeSchema } from "./memberships.js";

export const EmployeeStatusSchema = z.enum([
  "active",
  "on_leave",
  "terminated",
]);
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>;

export const TerminationReasonSchema = z.enum([
  "voluntary_resignation",
  "dismissal_disciplinary",
  "dismissal_objective",
  "contract_expiry",
  "retirement",
  "other",
]);
export type TerminationReason = z.infer<typeof TerminationReasonSchema>;

export const ListEmployeesQuerySchema = z.object({
  search: z.string().optional(),
  departmentId: z.guid().optional(),
  /** ORG-007: members of a group on today's business date. */
  groupId: z.guid().optional(),
  /**
   * ORG-007: how departmentId matches. "any" (the default) is the primary
   * department or a secondary membership active today; "primary" is the
   * primary department only.
   */
  membership: z.enum(["primary", "any"]).optional(),
  locationId: z.guid().optional(),
  status: EmployeeStatusSchema.optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
export type ListEmployeesQuery = z.infer<typeof ListEmployeesQuerySchema>;

/** ORG-007: a secondary membership active on today's business date. */
export const DirectoryMembershipSchema = z.object({
  type: MembershipTargetTypeSchema,
  /** The department or group id. */
  id: z.guid(),
  name: z.string(),
  allocationPercent: z.number().nullable(),
});
export type DirectoryMembership = z.infer<typeof DirectoryMembershipSchema>;

export const EmployeeListItemSchema = z.object({
  id: z.guid(),
  firstName: z.string(),
  lastName: z.string(),
  preferredName: z.string().nullable(),
  email: z.string().email(),
  status: z.string(),
  departmentName: z.string().nullable(),
  locationName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  managerName: z.string().nullable(),
  secondaryMemberships: z.array(DirectoryMembershipSchema),
});
export type EmployeeListItem = z.infer<typeof EmployeeListItemSchema>;

export const ListEmployeesResponseSchema = z.object({
  items: z.array(EmployeeListItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type ListEmployeesResponse = z.infer<typeof ListEmployeesResponseSchema>;

export const EmployeeProfileSchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  userId: z.guid().nullable(),
  departmentId: z.guid().nullable(),
  managerId: z.guid().nullable(),
  locationId: z.guid().nullable(),
  firstName: z.string(),
  lastName: z.string(),
  preferredName: z.string().nullable(),
  email: z.string().email(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  birthDate: z.string().nullable(),
  status: z.string(),
  terminationDate: z.string().nullable(),
  terminationReason: z.string().nullable(),
  departmentName: z.string().nullable(),
  locationName: z.string().nullable(),
  managerName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  employmentType: z.string().nullable(),
  /** LEA-002 (#131): weekly hours of the latest employment period (by start date). */
  workingHoursPerWeek: z.number().nullable(),
  startDate: z.string().nullable(),
  hasNationalId: z.boolean(),
  hasIban: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type EmployeeProfile = z.infer<typeof EmployeeProfileSchema>;

export const CreateEmployeeRequestSchema = z
  .object({
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    email: z.string().email("Valid email is required"),
    preferredName: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
    address: z.string().nullable().optional(),
    birthDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Format must be YYYY-MM-DD")
      .nullable()
      .optional(),
    /** ORG-007 (ADR 0008 decision 13): the primary department is required. */
    departmentId: z.guid("A primary department is required"),
    managerId: z.guid().nullable().optional(),
    locationId: z.guid().nullable().optional(),
    jobTitle: z.string().optional(),
    employmentType: z.string().optional(),
    /** Hours of the first employment period; needs jobTitle. Default 40. */
    workingHoursPerWeek: WeeklyContractHoursSchema.optional(),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Format must be YYYY-MM-DD")
      .optional(),
    nationalId: z.string().optional(),
    iban: z.string().optional(),
  })
  .refine(
    // Hours belong to the employment period, created only with a job title.
    (data) => data.workingHoursPerWeek === undefined || !!data.jobTitle,
    {
      message: "Weekly hours need a job title",
      path: ["workingHoursPerWeek"],
    },
  );
export type CreateEmployeeRequest = z.infer<typeof CreateEmployeeRequestSchema>;

/**
 * Strict: an unknown key is a validation error. `status` is not accepted
 * here; it changes only through POST /employees/:id/terminate, which keeps
 * the break-glass guard (AUTH-004), revokes access (EMP-007) and writes its
 * own audit entry.
 */
export const UpdateEmployeeRequestSchema = z.strictObject({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  preferredName: z.string().nullable().optional(),
  email: z.string().email().optional(),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  /**
   * ORG-007 (ADR 0008 decision 13): the primary department cannot be
   * cleared. An employee stored without one must get one in the same edit
   * (422 PRIMARY_DEPARTMENT_REQUIRED). Changing it ends a secondary
   * membership in the new department the day before.
   */
  departmentId: z.guid("A primary department is required").optional(),
  managerId: z.guid().nullable().optional(),
  locationId: z.guid().nullable().optional(),
  nationalId: z.string().optional(),
  iban: z.string().optional(),
});
export type UpdateEmployeeRequest = z.infer<typeof UpdateEmployeeRequestSchema>;

export const TerminateEmployeeRequestSchema = z.object({
  terminationDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Format must be YYYY-MM-DD"),
  terminationReason: TerminationReasonSchema,
});
export type TerminateEmployeeRequest = z.infer<
  typeof TerminateEmployeeRequestSchema
>;

export const RevealFieldRequestSchema = z.object({
  field: z.enum(["nationalId", "iban"]),
});
export type RevealFieldRequest = z.infer<typeof RevealFieldRequestSchema>;

export const RevealFieldResponseSchema = z.object({
  field: z.enum(["nationalId", "iban"]),
  value: z.string().nullable(),
});
export type RevealFieldResponse = z.infer<typeof RevealFieldResponseSchema>;

export const SelfServiceUpdateSchema = z.object({
  preferredName: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
});
export type SelfServiceUpdate = z.infer<typeof SelfServiceUpdateSchema>;
