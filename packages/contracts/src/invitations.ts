import { z } from "zod";
import { SessionResponseSchema } from "./auth.js";
import { AccessUntilSchema } from "./auditor-access.js";
import { roleHasEmployeeRecord } from "./permissions.js";

/**
 * TIM-008: an auditor invitation must carry the last day of access
 * (`accessUntil`, in the organization's time zone); other roles must not
 * (their access has no end date). The API also checks the day is today or
 * later and at most `auditorAccessMaxDays` days ahead. A kiosk device
 * account (TIM-010, ADR 0005) follows the auditor rules: an end date and no
 * department, because neither is an employee.
 */
export const CreateInvitationRequestSchema = z
  .object({
    email: z.string().email("Valid email is required"),
    role: z
      .enum(["admin", "manager", "employee", "auditor", "kiosk"])
      .default("employee"),
    /**
     * ORG-007 (ADR 0008 decision 13): primary department of the employee
     * created on accept. Required for every role but auditors, who get no
     * employee record and must not carry one.
     */
    departmentId: z.guid().optional(),
    /** TIM-008: last day of access, in the organization's time zone. */
    accessUntil: AccessUntilSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const employed = roleHasEmployeeRecord(value.role);
    if (!employed && value.accessUntil === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["accessUntil"],
        message: "An access end date is required for auditors and kiosks",
      });
    }
    if (employed && value.departmentId === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["departmentId"],
        message: "A primary department is required",
      });
    }
    if (!employed && value.departmentId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["departmentId"],
        message: "Auditors and kiosks do not belong to a department",
      });
    }
    if (employed && value.accessUntil !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["accessUntil"],
        message: "An access end date is only allowed for auditors and kiosks",
      });
    }
  });
export type CreateInvitationRequest = z.infer<
  typeof CreateInvitationRequestSchema
>;

export const InvitationResponseSchema = z.object({
  id: z.guid(),
  email: z.string().email(),
  role: z.string(),
  expiresAt: z.string().datetime(),
  /** TIM-008: auditors only; null for every other role. */
  accessExpiresAt: z.string().datetime().nullable(),
  acceptedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type InvitationResponse = z.infer<typeof InvitationResponseSchema>;

export const AcceptInvitationRequestSchema = z.object({
  token: z.string().min(10, "Valid token is required"),
  name: z.string().min(1, "Name is required"),
  password: z.string().min(8, "Password must have at least 8 characters"),
});
export type AcceptInvitationRequest = z.infer<
  typeof AcceptInvitationRequestSchema
>;

export const InvitationDetailsSchema = z.object({
  email: z.string().email(),
  role: z.string(),
  orgName: z.string(),
  expiresAt: z.string().datetime(),
});
export type InvitationDetails = z.infer<typeof InvitationDetailsSchema>;

/** An invitation can require a separate sign-in after it is accepted. */
export const AcceptInvitationResponseSchema = z.union([
  SessionResponseSchema,
  z.object({ requiresSignIn: z.literal(true) }),
]);
export type AcceptInvitationResponse = z.infer<
  typeof AcceptInvitationResponseSchema
>;

/**
 * AUTH-005: stable error code (409) for a resend of an invitation that was
 * accepted, cancelled, expired or whose auditor access has ended.
 */
export const INVITATION_NOT_PENDING_CODE = "INVITATION_NOT_PENDING";

/** AUTH-005: a resend rotates the link; the new expiry is returned. */
export const ResendInvitationResponseSchema = z.object({
  id: z.guid(),
  expiresAt: z.string().datetime(),
});
export type ResendInvitationResponse = z.infer<
  typeof ResendInvitationResponseSchema
>;
