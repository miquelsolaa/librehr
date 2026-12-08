import { z } from "zod";

export const OrganizationResponseSchema = z.object({
  id: z.guid(),
  name: z.string(),
  slug: z.string(),
  defaultLocale: z.enum(["ca", "es", "en"]),
  timezone: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrganizationResponse = z.infer<typeof OrganizationResponseSchema>;

/**
 * ORG-001: true for an IANA zone name such as Europe/Madrid or UTC. Offsets
 * such as "+01:00" are valid for Intl but are not IANA names, so the shape is
 * checked first and Intl then confirms the runtime knows the zone.
 */
export function isIanaTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/.test(value))
    return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const IanaTimeZoneSchema = z
  .string()
  .refine(
    isIanaTimeZone,
    "Time zone must be an IANA name, for example Europe/Madrid",
  );

export const UpdateOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  defaultLocale: z.enum(["ca", "es", "en"]).optional(),
  timezone: IanaTimeZoneSchema.optional(),
});
export type UpdateOrganization = z.infer<typeof UpdateOrganizationSchema>;

export const DepartmentSchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  name: z.string(),
  parentId: z.guid().nullable(),
  leadEmployeeId: z.guid().nullable(),
  minPresencePercent: z.number().int().min(0).max(100).nullable(),
  parentName: z.string().nullable().optional(),
  leadName: z.string().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Department = z.infer<typeof DepartmentSchema>;

export const DepartmentCoverageSchema = z.object({
  minPresencePercent: z.number().int().min(0).max(100),
});
export type DepartmentCoverage = z.infer<typeof DepartmentCoverageSchema>;

export const CreateDepartmentRequestSchema = z.object({
  name: z.string().min(1, "Department name is required"),
  parentId: z.guid().nullable().optional(),
  leadEmployeeId: z.guid().nullable().optional(),
});
export type CreateDepartmentRequest = z.infer<
  typeof CreateDepartmentRequestSchema
>;

export const LocationSchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  legalEntityId: z.guid(),
  name: z.string(),
  country: z.string(),
  region: z.string(),
  city: z.string(),
  timezone: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Location = z.infer<typeof LocationSchema>;

export const CreateLocationRequestSchema = z.object({
  legalEntityId: z.guid(),
  name: z.string().min(1, "Location name is required"),
  country: z.string().default("ES"),
  region: z.string().min(1, "Region / Autonomous community is required"),
  city: z.string().min(1, "City is required"),
  timezone: z.string().default("Europe/Madrid"),
});
export type CreateLocationRequest = z.infer<typeof CreateLocationRequestSchema>;

export const LegalEntityOptionSchema = z.object({
  id: z.guid(),
  name: z.string(),
});
export type LegalEntityOption = z.infer<typeof LegalEntityOptionSchema>;

export const LegalEntitySchema = z.object({
  id: z.guid(),
  organizationId: z.guid(),
  name: z.string(),
  cif: z.string(),
  country: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type LegalEntity = z.infer<typeof LegalEntitySchema>;

export const CreateLegalEntityRequestSchema = z.object({
  name: z.string().min(1, "Legal entity name is required"),
  cif: z.string().min(1, "Tax ID / CIF is required"),
  country: z.string().default("ES"),
});
export type CreateLegalEntityRequest = z.infer<
  typeof CreateLegalEntityRequestSchema
>;

/**
 * Request header that carries the one-time setup token of the first-run
 * wizard (ORG-001). The token is not part of the request body.
 */
export const SETUP_TOKEN_HEADER = "X-Setup-Token";

export const SetupWizardRequestSchema = z.object({
  orgName: z
    .string()
    .min(2, "Organization name must have at least 2 characters"),
  orgSlug: z
    .string()
    .min(2, "Slug must have at least 2 characters")
    .regex(
      /^[a-z0-9-]+$/,
      "Slug must only contain lowercase letters, numbers, and dashes",
    ),
  adminName: z.string().min(1, "Admin name is required"),
  adminEmail: z.string().email("Valid admin email is required"),
  adminPassword: z.string().min(8, "Password must have at least 8 characters"),
  defaultLocale: z.enum(["ca", "es", "en"]).default("es"),
  timezone: IanaTimeZoneSchema.default("Europe/Madrid"),
  legalEntityName: z.string().min(2, "Legal entity name is required"),
  legalEntityCif: z.string().min(8, "Valid CIF is required"),
  locationName: z.string().min(2, "Location name is required"),
  locationCity: z.string().min(2, "City is required"),
  locationRegion: z
    .string()
    .min(2, "Autonomous community / region is required"),
});
export type SetupWizardRequest = z.infer<typeof SetupWizardRequestSchema>;
