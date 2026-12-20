import "./extend-zod.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  zodToOpenAPIRegistry,
} from "@asteasolutions/zod-to-openapi";
import { ProblemDetailsSchema } from "../src/errors.js";
import {
  CalendarSubscriptionSchema,
  CreatedCalendarSubscriptionSchema,
} from "../src/calendar-subscription.js";
import { ListTimeCorrectionsQuerySchema } from "../src/time-queries.js";
import { EditionResponseSchema } from "../src/edition.js";
import {
  SsoAuthorizeRequestSchema,
  SsoAuthorizeResponseSchema,
  SsoConfigSchema,
  SsoErrorCodeSchema,
} from "../src/auth.js";
import {
  RetentionSettingsPatchSchema,
  RetentionSettingsSchema,
} from "../src/retention.js";
import {
  WorkingTimePolicyPatchSchema,
  WorkingTimePolicySettingsSchema,
} from "../src/working-time-policy.js";
import {
  EmailVerificationConfirmSchema,
  EmailVerificationRequestSchema,
  LoginEmailChangeConfirmSchema,
  LoginEmailChangeRequestSchema,
  LoginEmailChangeResponseSchema,
  PasswordResetConfirmSchema,
  PasswordResetRequestSchema,
  SignInRequestSchema,
  SessionResponseSchema,
  MeResponseSchema,
  OrgSecuritySettingsSchema,
  UpdateOrgSecuritySettingsSchema,
} from "../src/auth.js";
import {
  OrganizationResponseSchema,
  UpdateOrganizationSchema,
  DepartmentSchema,
  DepartmentCoverageSchema,
  CreateDepartmentRequestSchema,
  LocationSchema,
  LegalEntityOptionSchema,
  CreateLegalEntityRequestSchema,
  CreateLocationRequestSchema,
  UpdateLocationRequestSchema,
  SetupWizardRequestSchema,
} from "../src/org.js";
import {
  EmployeeListItemSchema,
  ListEmployeesResponseSchema,
  ListEmployeesQuerySchema,
  EmployeeProfileSchema,
  CreateEmployeeRequestSchema,
  UpdateEmployeeRequestSchema,
  TerminateEmployeeRequestSchema,
  RevealFieldRequestSchema,
  RevealFieldResponseSchema,
} from "../src/employees.js";
import {
  EmploymentPeriodSchema,
  CreateEmploymentPeriodSchema,
} from "../src/employment-history.js";
import {
  OrgGroupSchema,
  CreateOrgGroupRequestSchema,
  UpdateOrgGroupRequestSchema,
  OrgGroupKindSchema,
} from "../src/org-groups.js";
import {
  AuditChainStatusResponseSchema,
  AuditLogListResponseSchema,
  ExportAuditLogQuerySchema,
  ListAuditLogQuerySchema,
} from "../src/audit.js";
import {
  EmployeeMembershipSchema,
  CreateEmployeeMembershipRequestSchema,
  UpdateEmployeeMembershipRequestSchema,
  EndEmployeeMembershipRequestSchema,
  EmployeeMembershipWriteResponseSchema,
} from "../src/memberships.js";
import {
  CreateInvitationRequestSchema,
  InvitationResponseSchema,
  AcceptInvitationRequestSchema,
  AcceptInvitationResponseSchema,
  InvitationDetailsSchema,
  ResendInvitationResponseSchema,
} from "../src/invitations.js";
import {
  AuditorListResponseSchema,
  UpdateAuditorAccessRequestSchema,
  AuditorSchema,
} from "../src/auditor-access.js";
import {
  LeaveTypeSchema,
  CreateLeaveTypeRequestSchema,
  LeavePolicySchema,
  CreateLeavePolicyRequestSchema,
  UpdateLeavePolicyRequestSchema,
  LeaveBalanceSummarySchema,
  LeaveTypeBalanceSchema,
  LeaveLedgerEntrySchema,
  LeaveRequestSchema,
  CreateLeaveRequestSchema,
  DecideLeaveRequestSchema,
  AdjustBalanceRequestSchema,
  HolidaySchema,
  TeamAbsenceSchema,
  BlackoutPeriodSchema,
  CreateBlackoutPeriodSchema,
  ApprovalDelegationSchema,
  CreateApprovalDelegationSchema,
} from "../src/leave.js";
import {
  TeamAbsencesQuerySchema,
  LeaveBalanceQuerySchema,
  ListLeaveRequestsQuerySchema,
} from "../src/leave-queries.js";
import {
  NotificationItemSchema,
  NotificationListResponseSchema,
  ListNotificationsQuerySchema,
} from "../src/notifications.js";
import {
  TimeEventSchema,
  CreateScheduleAssignmentSchema,
  CreateScheduleAssignmentResponseSchema,
  ClockRequestSchema,
  ClockStatusResponseSchema,
  PeriodTimesheetResponseSchema,
  TimesheetQuerySchema,
  CreateTimeCorrectionSchema,
  DecideTimeCorrectionSchema,
  TimeCorrectionItemSchema,
  OfficialExportQuerySchema,
  OfficialExportResponseSchema,
  ExportEmployeesQuerySchema,
  ExportEmployeesResponseSchema,
  KioskClockRequestSchema,
  KioskClockResponseSchema,
  SetEmployeePinSchema,
  TimeBankRecordSchema,
  TimeBankSummarySchema,
  CreateTimeBankEntrySchema,
} from "../src/time.js";
import {
  DayTimeEventsQuerySchema,
  DayTimeEventsResponseSchema,
} from "../src/time-day-events.js";
import {
  SetEmployeeBadgeSchema,
  EmployeeBadgeResponseSchema,
} from "../src/kiosk-badge.js";
import {
  TimeExportJobRequestSchema,
  TimeExportJobSchema,
  TimeExportJobListResponseSchema,
} from "../src/time-export-jobs.js";
import {
  CloseTimesheetPeriodRequestSchema,
  CloseTimesheetPeriodResponseSchema,
  ReopenTimesheetPeriodRequestSchema,
  TimesheetClosureItemSchema,
  TimesheetClosuresQuerySchema,
  TimesheetClosuresResponseSchema,
} from "../src/time-closures.js";
import { PendingApprovalsSchema } from "../src/approvals.js";
import {
  DocumentItemSchema,
  CreateDocumentRequestSchema,
  BulkPayslipReportSchema,
  BulkPayslipUploadRequestSchema,
  ListDocumentsQuerySchema,
  ReplaceDocumentRequestSchema,
  DocumentDownloadSchema,
  DocumentVersionItemSchema,
} from "../src/documents.js";
import {
  ChecklistTemplateSchema,
  CreateChecklistTemplateSchema,
  ChecklistInstanceSchema,
  InstantiateChecklistSchema,
  EmployeeImportValidationResponseSchema,
  DataSubjectExportResponseSchema,
  ListChecklistTemplatesQuerySchema,
  ListChecklistInstancesQuerySchema,
} from "../src/lifecycle.js";
import {
  HeadcountReportQuerySchema,
  HeadcountReportResponseSchema,
  GestoriaExportQuerySchema as _GestoriaExportQuerySchema,
} from "../src/reports.js";
import {
  ReportsSummaryQuerySchema,
  ReportsSummaryResponseSchema,
} from "../src/reports-summary.js";
import {
  PersonalAccessTokenSchema,
  CreatePersonalAccessTokenSchema,
  TokenCreatedResponseSchema,
} from "../src/tokens.js";
import {
  ListSessionsResponseSchema,
  RevokeOtherSessionsResponseSchema,
} from "../src/sessions.js";
import { TwoFactorResetResponseSchema } from "../src/two-factor-reset.js";
import {
  CustomFieldDefinitionSchema,
  CreateCustomFieldDefinitionSchema,
  CustomFieldValueSchema,
  SetCustomFieldValueSchema,
} from "../src/custom-fields.js";
import {
  EmergencyContactSchema,
  CreateEmergencyContactSchema,
  UpdateEmergencyContactSchema,
} from "../src/emergency-contacts.js";
import {
  OrgChartResponseSchema,
  OrgChartNodeSchema,
} from "../src/org-chart.js";
import { SelfServiceUpdateSchema } from "../src/employees.js";
import {
  WebhookItemSchema,
  CreateWebhookRequestSchema,
  UpdateWebhookRequestSchema,
  TestWebhookResponseSchema,
} from "../src/webhooks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registry = new OpenAPIRegistry();

// Register schemas
registry.register("ProblemDetails", ProblemDetailsSchema);
registry.register("SignInRequest", SignInRequestSchema);
registry.register("SessionResponse", SessionResponseSchema);
registry.register("MeResponse", MeResponseSchema);
registry.register("LoginEmailChangeRequest", LoginEmailChangeRequestSchema);
registry.register("LoginEmailChangeConfirm", LoginEmailChangeConfirmSchema);
registry.register("LoginEmailChangeResponse", LoginEmailChangeResponseSchema);
registry.register("EditionResponse", EditionResponseSchema);
registry.register("OrganizationResponse", OrganizationResponseSchema);
registry.register("UpdateOrganization", UpdateOrganizationSchema);
registry.register("Department", DepartmentSchema);
registry.register("DepartmentCoverage", DepartmentCoverageSchema);
registry.register("CreateDepartmentRequest", CreateDepartmentRequestSchema);
registry.register("Location", LocationSchema);
registry.register("LegalEntityOption", LegalEntityOptionSchema);
registry.register("CreateLegalEntityRequest", CreateLegalEntityRequestSchema);
registry.register("CreateLocationRequest", CreateLocationRequestSchema);
registry.register("UpdateLocationRequest", UpdateLocationRequestSchema);
registry.register("SetupWizardRequest", SetupWizardRequestSchema);
registry.register("EmployeeListItem", EmployeeListItemSchema);
registry.register("ListEmployeesResponse", ListEmployeesResponseSchema);
registry.register("EmployeeProfile", EmployeeProfileSchema);
registry.register("EmploymentPeriod", EmploymentPeriodSchema);
registry.register("CreateEmploymentPeriod", CreateEmploymentPeriodSchema);
registry.register("OrgGroup", OrgGroupSchema);
registry.register("CreateOrgGroupRequest", CreateOrgGroupRequestSchema);
registry.register("UpdateOrgGroupRequest", UpdateOrgGroupRequestSchema);
registry.register("EmployeeMembership", EmployeeMembershipSchema);
registry.register(
  "CreateEmployeeMembershipRequest",
  CreateEmployeeMembershipRequestSchema,
);
registry.register(
  "UpdateEmployeeMembershipRequest",
  UpdateEmployeeMembershipRequestSchema,
);
registry.register(
  "EndEmployeeMembershipRequest",
  EndEmployeeMembershipRequestSchema,
);
registry.register(
  "EmployeeMembershipWriteResponse",
  EmployeeMembershipWriteResponseSchema,
);
registry.register("CreateEmployeeRequest", CreateEmployeeRequestSchema);
registry.register("UpdateEmployeeRequest", UpdateEmployeeRequestSchema);
registry.register("TerminateEmployeeRequest", TerminateEmployeeRequestSchema);
registry.register("RevealFieldRequest", RevealFieldRequestSchema);
registry.register("RevealFieldResponse", RevealFieldResponseSchema);
registry.register("CreateInvitationRequest", CreateInvitationRequestSchema);
registry.register("InvitationResponse", InvitationResponseSchema);
registry.register("AcceptInvitationRequest", AcceptInvitationRequestSchema);
registry.register("InvitationDetails", InvitationDetailsSchema);
registry.register("LeaveType", LeaveTypeSchema);
registry.register("CreateLeaveTypeRequest", CreateLeaveTypeRequestSchema);
registry.register("LeavePolicy", LeavePolicySchema);
registry.register("CreateLeavePolicyRequest", CreateLeavePolicyRequestSchema);
registry.register("UpdateLeavePolicyRequest", UpdateLeavePolicyRequestSchema);
registry.register("LeaveTypeBalance", LeaveTypeBalanceSchema);
registry.register("LeaveBalanceSummary", LeaveBalanceSummarySchema);
registry.register("LeaveLedgerEntry", LeaveLedgerEntrySchema);
registry.register("LeaveRequest", LeaveRequestSchema);
registry.register("CreateLeaveRequest", CreateLeaveRequestSchema);
registry.register("DecideLeaveRequest", DecideLeaveRequestSchema);
registry.register("AdjustBalanceRequest", AdjustBalanceRequestSchema);
registry.register("Holiday", HolidaySchema);
registry.register("TeamAbsence", TeamAbsenceSchema);
registry.register("CalendarSubscription", CalendarSubscriptionSchema);
registry.register(
  "CreatedCalendarSubscription",
  CreatedCalendarSubscriptionSchema,
);
registry.register("BlackoutPeriod", BlackoutPeriodSchema);
registry.register("CreateBlackoutPeriod", CreateBlackoutPeriodSchema);
registry.register("ApprovalDelegation", ApprovalDelegationSchema);
registry.register("CreateApprovalDelegation", CreateApprovalDelegationSchema);
registry.register("NotificationItem", NotificationItemSchema);
registry.register("NotificationListResponse", NotificationListResponseSchema);
registry.register("TimeEvent", TimeEventSchema);
registry.register("CreateScheduleAssignment", CreateScheduleAssignmentSchema);
registry.register(
  "CreateScheduleAssignmentResponse",
  CreateScheduleAssignmentResponseSchema,
);
registry.register("ClockRequest", ClockRequestSchema);
registry.register("ClockStatusResponse", ClockStatusResponseSchema);
registry.register("PeriodTimesheetResponse", PeriodTimesheetResponseSchema);
registry.register("CreateTimeCorrection", CreateTimeCorrectionSchema);
registry.register("DecideTimeCorrection", DecideTimeCorrectionSchema);
registry.register("TimeCorrectionItem", TimeCorrectionItemSchema);
registry.register("PendingApprovals", PendingApprovalsSchema);
registry.register("OfficialExportResponse", OfficialExportResponseSchema);
registry.register("ExportEmployeesResponse", ExportEmployeesResponseSchema);
registry.register("TimeExportJobRequest", TimeExportJobRequestSchema);
registry.register("TimeExportJob", TimeExportJobSchema);
registry.register("TimeExportJobListResponse", TimeExportJobListResponseSchema);
registry.register("KioskClockRequest", KioskClockRequestSchema);
registry.register("KioskClockResponse", KioskClockResponseSchema);
registry.register("SetEmployeePin", SetEmployeePinSchema);
registry.register("SetEmployeeBadge", SetEmployeeBadgeSchema);
registry.register("EmployeeBadgeResponse", EmployeeBadgeResponseSchema);
registry.register("TimeBankRecord", TimeBankRecordSchema);
registry.register("TimeBankSummary", TimeBankSummarySchema);
registry.register("CreateTimeBankEntry", CreateTimeBankEntrySchema);
registry.register(
  "CloseTimesheetPeriodRequest",
  CloseTimesheetPeriodRequestSchema,
);
registry.register(
  "CloseTimesheetPeriodResponse",
  CloseTimesheetPeriodResponseSchema,
);
registry.register(
  "ReopenTimesheetPeriodRequest",
  ReopenTimesheetPeriodRequestSchema,
);
registry.register("TimesheetClosureItem", TimesheetClosureItemSchema);
registry.register("TimesheetClosuresResponse", TimesheetClosuresResponseSchema);
registry.register("DocumentItem", DocumentItemSchema);
registry.register("CreateDocumentRequest", CreateDocumentRequestSchema);
registry.register("BulkPayslipReport", BulkPayslipReportSchema);
registry.register("BulkPayslipUploadRequest", BulkPayslipUploadRequestSchema);
registry.register("ChecklistTemplate", ChecklistTemplateSchema);
registry.register("CreateChecklistTemplate", CreateChecklistTemplateSchema);
registry.register("ChecklistInstance", ChecklistInstanceSchema);
registry.register("InstantiateChecklist", InstantiateChecklistSchema);
registry.register(
  "EmployeeImportValidationResponse",
  EmployeeImportValidationResponseSchema,
);
registry.register("DataSubjectExportResponse", DataSubjectExportResponseSchema);
registry.register("ReportsSummaryResponse", ReportsSummaryResponseSchema);
registry.register("PersonalAccessToken", PersonalAccessTokenSchema);
registry.register("CreatePersonalAccessToken", CreatePersonalAccessTokenSchema);
registry.register("TokenCreatedResponse", TokenCreatedResponseSchema);
registry.register("CustomFieldDefinition", CustomFieldDefinitionSchema);
registry.register(
  "CreateCustomFieldDefinition",
  CreateCustomFieldDefinitionSchema,
);
registry.register("CustomFieldValue", CustomFieldValueSchema);
registry.register("SetCustomFieldValue", SetCustomFieldValueSchema);
registry.register("EmergencyContact", EmergencyContactSchema);
registry.register("CreateEmergencyContact", CreateEmergencyContactSchema);
registry.register("UpdateEmergencyContact", UpdateEmergencyContactSchema);
// A recursive (lazy) schema cannot be expanded, so it is described here
// instead of in the schema file, which the web app also imports.
zodToOpenAPIRegistry.add(OrgChartNodeSchema, {
  type: "object",
  description: "Org chart hierarchy node",
});
registry.register("OrgChartNode", OrgChartNodeSchema);
registry.register("OrgChartResponse", OrgChartResponseSchema);
registry.register("SelfServiceUpdate", SelfServiceUpdateSchema);
registry.register("WebhookItem", WebhookItemSchema);
registry.register("CreateWebhookRequest", CreateWebhookRequestSchema);
registry.register("UpdateWebhookRequest", UpdateWebhookRequestSchema);
registry.register("TestWebhookResponse", TestWebhookResponseSchema);

// Register endpoints
registry.registerPath({
  method: "get",
  path: "/healthz",
  summary: "Liveness check",
  responses: { 200: { description: "API is healthy and alive" } },
});

registry.registerPath({
  method: "get",
  path: "/readyz",
  summary: "Readiness check",
  responses: {
    200: { description: "API and database are ready" },
    503: { description: "Service unavailable" },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/auth/sign-in",
  summary: "Authenticate with email and password",
  request: {
    body: { content: { "application/json": { schema: SignInRequestSchema } } },
  },
  responses: {
    200: {
      description: "Authentication successful",
      content: { "application/json": { schema: SessionResponseSchema } },
    },
    400: {
      description: "Validation failure",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Invalid credentials",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "SSO_REQUIRED: the password is correct, but every organization of the account requires single sign-on (AUTH-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/auth/password-reset",
  summary:
    "Ask for a password reset link (AUTH-001). Answers 202 whether or not the email has an account; the link expires in 1 hour",
  request: {
    body: {
      content: { "application/json": { schema: PasswordResetRequestSchema } },
    },
  },
  responses: {
    202: {
      description: "Accepted; an email is sent if the account exists",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    400: {
      description: "Validation failure",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/auth/password-reset/confirm",
  summary:
    "Set a new password with a reset link token (AUTH-001). The token works once; every session of the account is revoked",
  request: {
    body: {
      content: { "application/json": { schema: PasswordResetConfirmSchema } },
    },
  },
  responses: {
    200: {
      description: "Password changed",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    400: {
      description:
        "Validation failure, or RESET_TOKEN_INVALID for an unknown, used or expired token",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/auth/email-verification",
  summary:
    "Email a verification link to the signed-in account (AUTH-001). Interactive sessions only; answers 202 and sends nothing when the email is already verified",
  request: {
    body: {
      content: {
        "application/json": { schema: EmailVerificationRequestSchema },
      },
    },
  },
  responses: {
    202: {
      description: "Accepted; a link is emailed if the email is unverified",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    400: {
      description: "Validation failure",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not signed in",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Personal access tokens cannot request links",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    503: {
      description:
        "EMAIL_UNAVAILABLE: SMTP or APP_URL is not configured on this instance",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/auth/email-verification/confirm",
  summary:
    "Confirm the account's email with a verification link token and the account password (AUTH-001). No sign-in needed and none is granted; the token works once, and a wrong password spends nothing",
  request: {
    body: {
      content: {
        "application/json": { schema: EmailVerificationConfirmSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Email verified",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    400: {
      description:
        "Validation failure, or VERIFICATION_TOKEN_INVALID for an unknown, used, expired or outdated token",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description:
        "INVALID_CREDENTIALS: the password is not the password of the link's account",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/sso/config",
  summary:
    "Read the organization's stored single sign-on configuration (admin, hr_admin). Available without a Business licence (LIC-003); the client secret is never returned",
  responses: {
    200: {
      description: "The stored configuration, or null when there is none",
      content: {
        "application/json": { schema: SsoConfigSchema.nullable() },
      },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/sso/config/disable",
  summary:
    "Switch the stored single sign-on configuration off without a Business licence (admin, LIC-003)",
  responses: {
    200: {
      description: "The configuration, now disabled and not enforced",
      content: { "application/json": { schema: SsoConfigSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No configuration is stored",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/sso/config",
  summary:
    "Create or change the single sign-on configuration (admin). Business edition (AUTH-004)",
  responses: {
    200: {
      description: "The saved configuration",
      content: { "application/json": { schema: SsoConfigSchema } },
    },
    400: {
      description:
        "Validation error, including an issuerUrl that is not https, is a Microsoft multi-tenant endpoint, or whose discovery document cannot be read through the outbound guard",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "FORBIDDEN, or LICENSE_REQUIRED without a Business licence that grants sso (LIC-003)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "SSO_BREAK_GLASS_REQUIRED: SSO is required, but no admin of the organization has two-factor authentication to keep password sign-in (AUTH-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/sso/authorize",
  summary:
    "Start an OIDC sign-in for an email address. Business edition (AUTH-004). Sets the HttpOnly librehr_sso_state cookie that the callback checks",
  request: {
    body: {
      content: { "application/json": { schema: SsoAuthorizeRequestSchema } },
    },
  },
  responses: {
    200: {
      description:
        "The identity provider's authorization URL (code flow with PKCE S256 and a nonce)",
      content: { "application/json": { schema: SsoAuthorizeResponseSchema } },
    },
    400: {
      description: "Validation error",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "LICENSE_REQUIRED without a Business licence that grants sso (LIC-003)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No provider for this email domain",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    502: {
      description:
        "SSO_UNAVAILABLE: the identity provider's discovery document could not be read",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/sso/callback",
  summary:
    "OIDC redirect URI (browser navigation). Verifies state, PKCE and the id_token, then opens a session pinned to the configuration's organization. Business edition (AUTH-004)",
  request: {
    query: z.object({
      state: z.string().optional(),
      code: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  responses: {
    302: {
      description: `Always a redirect to the web app: /{locale}/sso/complete on success, /{locale}/sign-in#sso_challenge=... when local 2FA is required, or /{locale}/sign-in?sso_error=CODE with one of ${SsoErrorCodeSchema.options.join(", ")}`,
    },
    403: {
      description:
        "LICENSE_REQUIRED without a Business licence that grants sso (LIC-003)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many requests",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/edition",
  summary:
    "Get the instance edition and licensed Business features (LIC-001); licensee and expiry for admins only",
  responses: {
    200: {
      description: "Edition and licence status",
      content: { "application/json": { schema: EditionResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/me",
  summary: "Get current authenticated user and organization session",
  responses: {
    200: {
      description: "Current user session profile",
      content: { "application/json": { schema: MeResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

const loginEmailChangeResponses = {
  400: {
    description: "Malformed JSON",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
  401: {
    description: "Interactive session required or password rejected",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
  403: {
    description: "Personal access tokens are refused",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
  422: {
    description: "Invalid request fields",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
  429: {
    description: "Rate limit exceeded",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
} as const;

registry.registerPath({
  method: "post",
  path: "/v1/me/email",
  summary: "Request a change to the signed-in account's login email",
  description:
    "Requires an interactive session and the current password. The current login remains active until the new address is confirmed.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: LoginEmailChangeRequestSchema },
      },
    },
  },
  responses: {
    ...loginEmailChangeResponses,
    202: {
      description: "Verification email and notice accepted for delivery",
      content: {
        "application/json": { schema: LoginEmailChangeResponseSchema },
      },
    },
    403: {
      description:
        "Personal access token or an account without a local password",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "The requested email is the current login email",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    503: {
      description: "Email delivery is not configured",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/me/email/confirm",
  summary: "Confirm the login email with a single-use link",
  description:
    "Requires an interactive session for the requesting account. Revokes its sessions and personal access tokens on success.",
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: LoginEmailChangeConfirmSchema },
      },
    },
  },
  responses: {
    ...loginEmailChangeResponses,
    200: {
      description: "Login email changed",
      content: {
        "application/json": { schema: LoginEmailChangeResponseSchema },
      },
    },
    404: {
      description: "Unknown, expired, used, or cross-account confirmation link",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "The requested login email is in use",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/org",
  summary: "Get active organization details",
  responses: {
    200: {
      description: "Organization details",
      content: { "application/json": { schema: OrganizationResponseSchema } },
    },
    401: {
      description: "Unauthorized",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/org",
  summary:
    "Update organization name, default locale or time zone (ADM-003). Administrator sessions only; audited as org.update with the changed field names",
  request: {
    body: {
      content: { "application/json": { schema: UpdateOrganizationSchema } },
    },
  },
  responses: {
    200: {
      description: "Updated organization",
      content: { "application/json": { schema: OrganizationResponseSchema } },
    },
    400: {
      description: "Invalid name, locale or IANA time zone",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden: administrator session required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Employees
registry.registerPath({
  method: "get",
  path: "/v1/employees/{id}/employment-history",
  summary: "List employment periods in scope",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Employment periods",
      content: {
        "application/json": { schema: z.array(EmploymentPeriodSchema) },
      },
    },
    403: { description: "Forbidden" },
    404: { description: "Employee not found" },
  },
});
registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/employment-history",
  summary: "Append a non-overlapping employment period",
  request: {
    params: z.object({ id: z.guid() }),
    body: {
      content: { "application/json": { schema: CreateEmploymentPeriodSchema } },
    },
  },
  responses: {
    201: {
      description: "Employment period created",
      content: { "application/json": { schema: EmploymentPeriodSchema } },
    },
    400: { description: "Invalid period" },
    403: { description: "Forbidden" },
    404: { description: "Employee not found" },
    409: { description: "Overlapping period" },
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/employees",
  summary:
    "List employees with search, filter, and pagination. The department filter matches the primary department or, unless membership=primary, a secondary membership active today (ORG-007)",
  request: { query: ListEmployeesQuerySchema },
  responses: {
    200: {
      description: "Paginated list of employees",
      content: { "application/json": { schema: ListEmployeesResponseSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/employees",
  summary: "Create a new employee with encrypted sensitive fields",
  request: {
    body: {
      content: { "application/json": { schema: CreateEmployeeRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Employee created successfully",
      content: { "application/json": { schema: EmployeeProfileSchema } },
    },
    404: {
      description:
        "The department, manager or location is not in this organization (DEPARTMENT_NOT_FOUND, MANAGER_NOT_FOUND, LOCATION_NOT_FOUND); a foreign id gets the same response as an unknown one",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/employees/export",
  summary:
    "Download the employee directory as CSV with the same filters as GET /v1/employees (EMP-001). Organization- and reports-scoped readers only; audited as employee.directory_export",
  request: { query: ListEmployeesQuerySchema },
  responses: {
    200: {
      description: "Directory CSV (directory fields only)",
      content: { "text/csv": { schema: z.string() } },
    },
    400: {
      description: "Invalid filter",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden for this role",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/employees/{id}",
  summary: "Get employee profile by ID",
  responses: {
    200: {
      description: "Employee profile details",
      content: { "application/json": { schema: EmployeeProfileSchema } },
    },
    404: {
      description: "Employee not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/employees/{id}",
  summary: "Update employee profile details",
  request: {
    body: {
      content: { "application/json": { schema: UpdateEmployeeRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Employee updated successfully",
      content: { "application/json": { schema: EmployeeProfileSchema } },
    },
    404: {
      description:
        "The employee is not found, or a changed department, manager or location is not in this organization (DEPARTMENT_NOT_FOUND, MANAGER_NOT_FOUND, LOCATION_NOT_FOUND)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/terminate",
  summary: "Offboard / terminate an employee with statutory reason",
  request: {
    body: {
      content: {
        "application/json": { schema: TerminateEmployeeRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Employee terminated successfully",
      content: { "application/json": { schema: EmployeeProfileSchema } },
    },
    409: {
      description:
        "LAST_ADMIN: the employee is the organization's last active admin. SSO_BREAK_GLASS_REQUIRED: the employee is the last admin with two-factor authentication of an organization that requires single sign-on (AUTH-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/two-factor/reset",
  summary:
    "Reset the lost second factor of another member of this organization only (admin, session-only, audited, AUTH-003). Ends their sessions and personal access tokens.",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Second factor reset; the member enrols again",
      content: {
        "application/json": { schema: TwoFactorResetResponseSchema },
      },
    },
    401: {
      description: "Not signed in",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "Not an admin, a personal access token, or TWO_FACTOR_RESET_SELF (your own account)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No employee with an account in this organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "TWO_FACTOR_NOT_ENABLED, TWO_FACTOR_RESET_OTHER_ORGANIZATION (the operator resets it) or SSO_BREAK_GLASS_REQUIRED",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/reveal",
  summary: "Reveal sensitive employee field (audited)",
  request: {
    body: {
      content: { "application/json": { schema: RevealFieldRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Decrypted sensitive value",
      content: { "application/json": { schema: RevealFieldResponseSchema } },
    },
  },
});

// Organization structure & setup
registry.registerPath({
  method: "get",
  path: "/v1/org/departments",
  summary: "List all organization departments",
  responses: {
    200: {
      description: "List of departments",
      content: { "application/json": { schema: z.array(DepartmentSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/org/departments",
  summary: "Create a new department",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateDepartmentRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Department created",
      content: { "application/json": { schema: DepartmentSchema } },
    },
  },
});

registry.registerPath({
  method: "put",
  path: "/v1/org/departments/{id}/coverage",
  summary: "Set department minimum presence percentage",
  request: {
    params: z.object({ id: z.guid() }),
    body: {
      content: { "application/json": { schema: DepartmentCoverageSchema } },
    },
  },
  responses: {
    200: {
      description: "Coverage updated",
      content: { "application/json": { schema: DepartmentCoverageSchema } },
    },
    400: {
      description: "Invalid request",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Department not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// ORG-003/007 (ADR 0008): teams, projects, areas and secondary memberships
const problem = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: ProblemDetailsSchema } },
});
const groupId = z.object({ id: z.guid() });
const membershipIds = z.object({ id: z.guid(), membershipId: z.guid() });
registry.registerPath({
  method: "get",
  path: "/v1/org/groups",
  summary: "List teams, projects and areas (org.read)",
  request: {
    query: z.object({
      kind: OrgGroupKindSchema.optional(),
      includeArchived: z.enum(["true", "false"]).optional(),
    }),
  },
  responses: {
    200: {
      description: "Groups, active only unless includeArchived=true",
      content: { "application/json": { schema: z.array(OrgGroupSchema) } },
    },
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
  },
});
registry.registerPath({
  method: "post",
  path: "/v1/org/groups",
  summary: "Create a team, project or area (org.write, audited)",
  request: {
    body: {
      content: { "application/json": { schema: CreateOrgGroupRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Group created",
      content: { "application/json": { schema: OrgGroupSchema } },
    },
    400: problem("Invalid group"),
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
    404: problem("Parent group, department or lead employee not found"),
    409: problem("An active group of this kind has that name"),
    422: problem("Invalid group parent or department"),
  },
});
registry.registerPath({
  method: "patch",
  path: "/v1/org/groups/{id}",
  summary: "Update a team, project or area (org.write, audited)",
  request: {
    params: groupId,
    body: {
      content: { "application/json": { schema: UpdateOrgGroupRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Group updated",
      content: { "application/json": { schema: OrgGroupSchema } },
    },
    400: problem("Invalid group"),
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
    404: problem("Group, parent, department or lead not found"),
    409: problem("Name taken, or the group is archived"),
    422: problem("Invalid parent, department or dates"),
  },
});
registry.registerPath({
  method: "post",
  path: "/v1/org/groups/{id}/archive",
  summary: "Archive a team, project or area (idempotent)",
  request: { params: groupId },
  responses: {
    200: {
      description: "Group archived",
      content: { "application/json": { schema: OrgGroupSchema } },
    },
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
    404: problem("Group not found"),
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/employees/{id}/memberships",
  summary:
    "List an employee's secondary memberships, current and past (employee.read)",
  request: { params: groupId },
  responses: {
    200: {
      description: "Memberships, newest first",
      content: {
        "application/json": { schema: z.array(EmployeeMembershipSchema) },
      },
    },
    401: problem("Unauthorized"),
    403: problem("Employee outside your scope"),
    404: problem("Employee not found"),
  },
});
registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/memberships",
  summary:
    "Add a secondary membership in a department, project or area (employee.write, audited)",
  description:
    "overAllocation warns, without blocking, when the employee's secondary allocations add up to more than 100% on some day.",
  request: {
    params: groupId,
    body: {
      content: {
        "application/json": { schema: CreateEmployeeMembershipRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Membership created",
      content: {
        "application/json": { schema: EmployeeMembershipWriteResponseSchema },
      },
    },
    400: problem("Invalid membership"),
    401: problem("Unauthorized"),
    403: problem("Employee outside your scope"),
    404: problem("Employee, department or group not found"),
    409: problem("Overlapping membership, or the group is archived"),
    422: problem("The department is the employee's primary one"),
  },
});
registry.registerPath({
  method: "patch",
  path: "/v1/employees/{id}/memberships/{membershipId}",
  summary: "Change a membership's dates, allocation or role (audited)",
  request: {
    params: membershipIds,
    body: {
      content: {
        "application/json": { schema: UpdateEmployeeMembershipRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Membership updated",
      content: {
        "application/json": { schema: EmployeeMembershipWriteResponseSchema },
      },
    },
    400: problem("Invalid membership"),
    401: problem("Unauthorized"),
    403: problem("Employee outside your scope"),
    404: problem("Employee or membership not found"),
    409: problem("Overlapping membership"),
    422: problem("End date before start date"),
  },
});
registry.registerPath({
  method: "post",
  path: "/v1/employees/{id}/memberships/{membershipId}/end",
  summary: "End a membership on a date; the row is kept as history (audited)",
  request: {
    params: membershipIds,
    body: {
      content: {
        "application/json": { schema: EndEmployeeMembershipRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Membership ended",
      content: { "application/json": { schema: EmployeeMembershipSchema } },
    },
    400: problem("Invalid end"),
    401: problem("Unauthorized"),
    403: problem("Employee outside your scope"),
    404: problem("Employee or membership not found"),
    409: problem("Already ended, or extending it would overlap"),
    422: problem("End date before start date"),
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/org/legal-entities",
  summary: "List organization legal entities",
  responses: {
    200: {
      description: "Legal entities",
      content: {
        "application/json": { schema: z.array(LegalEntityOptionSchema) },
      },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/org/legal-entities",
  summary: "Create an organization legal entity",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateLegalEntityRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Legal entity created",
      content: { "application/json": { schema: LegalEntityOptionSchema } },
    },
    400: {
      description: "Invalid request",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/org/locations",
  summary: "List all locations / work centers",
  responses: {
    200: {
      description: "List of locations",
      content: { "application/json": { schema: z.array(LocationSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/org/locations",
  summary: "Create a new location",
  request: {
    body: {
      content: { "application/json": { schema: CreateLocationRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Location created",
      content: { "application/json": { schema: LocationSchema } },
    },
    404: {
      description: "Legal entity not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/org/locations/{id}",
  summary:
    "Correct a work center's name, region, city or time zone (org.write, audited)",
  request: {
    params: z.object({ id: z.guid() }),
    body: {
      content: { "application/json": { schema: UpdateLocationRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Location updated",
      content: { "application/json": { schema: LocationSchema } },
    },
    400: problem(
      "Invalid location details, e.g. a time zone that is not an IANA name",
    ),
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
    404: problem("Location not found"),
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/org/setup-wizard",
  summary: "Bootstrap initial organization and admin (First-run wizard)",
  description:
    "Requires the operator's one-time setup token in the `X-Setup-Token` header (ORG-001). The token is checked before the body: a missing or wrong token gets 403 `SETUP_TOKEN_INVALID` and counts against the per-client rate limit. Operators print it with the `setup-token` CLI; see docs/guides/self-hosting.md.",
  request: {
    headers: z.object({
      "X-Setup-Token": z.string(),
    }),
    body: {
      content: { "application/json": { schema: SetupWizardRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Organization bootstrapped successfully",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
            organizationId: z.guid(),
          }),
        },
      },
    },
    400: {
      description: "Invalid request body",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Missing or wrong setup token (`SETUP_TOKEN_INVALID`)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "The instance already has an organization (`SETUP_ALREADY_COMPLETED`)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "Too many attempts from this client",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Invitations
registry.registerPath({
  method: "post",
  path: "/v1/invitations",
  summary: "Invite a new member via email",
  description:
    "Admins only. Inviting an `admin` or an `auditor` grants access, so it needs an interactive session: a personal access token, even an admin-scoped one, gets 403 `TOKEN_SCOPE_INSUFFICIENT` and nothing is created (TIM-008, issue #35). `manager` and `employee` invitations accept admin-scoped tokens.",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateInvitationRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Invitation created and email queued",
      content: { "application/json": { schema: InvitationResponseSchema } },
    },
    400: {
      description:
        "VALIDATION_FAILED, AUDITOR_ACCESS_END_IN_PAST or AUDITOR_ACCESS_END_TOO_FAR",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "FORBIDDEN (not an admin), or TOKEN_SCOPE_INSUFFICIENT: a personal access token inviting an admin or an auditor, or without the admin scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 30 invitations by this user in an hour (AUTH-005); Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/invitations/{token}",
  summary: "Validate invitation token and retrieve details",
  responses: {
    200: {
      description: "Invitation details",
      content: { "application/json": { schema: InvitationDetailsSchema } },
    },
    410: {
      description:
        "Link expired (INVITATION_EXPIRED), already used (INVITATION_ALREADY_ACCEPTED) or the auditor access it grants has ended (INVITATION_ACCESS_EXPIRED)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 30 lookups from this client address in a minute (AUTH-001); Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// AUTH-005: rotates the link of a pending invitation and sends it again.
registry.registerPath({
  method: "post",
  path: "/v1/invitations/{id}/resend",
  summary:
    "Resend a pending invitation: new link, 7-day expiry, email sent again (AUTH-005, audit-logged)",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Link rotated and email sent; the old link stops working",
      content: {
        "application/json": { schema: ResendInvitationResponseSchema },
      },
    },
    403: {
      description:
        "Not an admin, or an admin or auditor invitation sent with a personal access token (TOKEN_SCOPE_INSUFFICIENT)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No invitation with this id in the organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "INVITATION_NOT_PENDING: the invitation was accepted, cancelled, expired or its auditor access has ended; nothing changes",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: too many resends by this admin, or of this invitation, in an hour",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    502: {
      description:
        "INVITATION_EMAIL_FAILED: the new link was not delivered; send the invitation again",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    503: {
      description:
        "MAIL_NOT_CONFIGURED: invitation emails are off (APP_URL or SMTP); nothing changes",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/invitations/accept",
  summary: "Accept invitation and complete user account registration",
  request: {
    body: {
      content: {
        "application/json": { schema: AcceptInvitationRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description:
        "Invitation accepted, with a session or a requirement to sign in",
      content: {
        "application/json": { schema: AcceptInvitationResponseSchema },
      },
    },
    403: {
      description:
        "SSO_REQUIRED: the invitation was accepted, but the organization requires single sign-on, so no password session is opened (AUTH-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "SSO_BREAK_GLASS_REQUIRED: accepting would demote the last admin with two-factor authentication of an organization that requires single sign-on; nothing is accepted (AUTH-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 10 attempts from this client address in a minute, or 5 for this invitation in 15 minutes from any address (AUTH-001); Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Organization security settings (AUTH-003, TIM-008, ORG-007 lead visibility)
const retentionSettingsOk = {
  description: "Tenant retention periods and the latest report",
  content: { "application/json": { schema: RetentionSettingsSchema } },
};
registry.registerPath({
  method: "get",
  path: "/v1/settings/retention",
  summary: "Read reporting periods and the latest retention counts",
  responses: {
    200: retentionSettingsOk,
    401: {
      description: "Authentication required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Administrator session required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});
registry.registerPath({
  method: "patch",
  path: "/v1/settings/retention",
  summary: "Set retention reporting periods for the organization",
  request: {
    body: {
      content: { "application/json": { schema: RetentionSettingsPatchSchema } },
    },
  },
  responses: {
    200: retentionSettingsOk,
    401: {
      description: "Authentication required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Administrator session required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "Enforcement is configured for a requested category",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description: "Invalid retention category or period",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// TIM-005 organization working-time policy
const workingTimeSettingsOk = {
  description:
    "The organization's working-time policy (the statutory defaults until one is saved) and those defaults",
  content: { "application/json": { schema: WorkingTimePolicySettingsSchema } },
};
const adminSessionResponses = {
  401: {
    description: "Authentication required",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
  403: {
    description:
      "Administrator session required (personal access tokens are refused)",
    content: { "application/problem+json": { schema: ProblemDetailsSchema } },
  },
};
registry.registerPath({
  method: "get",
  path: "/v1/settings/working-time",
  summary: "Read the working-time limits roster and timesheet warnings use",
  responses: { 200: workingTimeSettingsOk, ...adminSessionResponses },
});
registry.registerPath({
  method: "patch",
  path: "/v1/settings/working-time",
  summary: "Change the organization's working-time limits",
  description:
    "Minimum daily rest (1-24 h), maximum daily (1-24 h) and weekly (1-80 h) hours in steps of 0.25, and whether the weekly maximum is measured per ISO week or averaged over the calendar year (ET art. 34.1). Fields left out keep their value. Warnings only: nothing is ever blocked. Each change is audited as organization.working_time_updated with the previous and new values.",
  request: {
    body: {
      content: { "application/json": { schema: WorkingTimePolicyPatchSchema } },
    },
  },
  responses: {
    200: workingTimeSettingsOk,
    ...adminSessionResponses,
    422: {
      description:
        "Invalid value, unknown field or empty patch; INVALID_WORKING_TIME_POLICY when the daily maximum would exceed the weekly one",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/settings/security",
  summary: "Read the organization's security settings",
  responses: {
    200: {
      description: "Organization security settings",
      content: { "application/json": { schema: OrgSecuritySettingsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/settings/security",
  summary:
    "Update the organization's security settings (admin only, audit-logged)",
  request: {
    body: {
      content: {
        "application/json": { schema: UpdateOrgSecuritySettingsSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Settings as stored",
      content: { "application/json": { schema: OrgSecuritySettingsSchema } },
    },
    400: {
      description: "Invalid settings",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "TWO_FACTOR_REQUIRED_TO_ENFORCE: requiring 2FA needs an admin who has 2FA (AUTH-003)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Inspector / auditor access (TIM-008)
registry.registerPath({
  method: "delete",
  path: "/v1/auditors/invitations/{id}",
  summary: "Cancel a pending auditor invitation (audit-logged)",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Invitation cancelled",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No pending auditor invitation with this id",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/auditors",
  summary: "List the organization's auditors and their access end dates",
  responses: {
    200: {
      description: "Auditors of the organization",
      content: { "application/json": { schema: AuditorListResponseSchema } },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/auditors/{userId}/access",
  summary:
    "Move an auditor's access end date or revoke access now (audit-logged)",
  request: {
    params: z.object({ userId: z.guid() }),
    body: {
      content: {
        "application/json": { schema: UpdateAuditorAccessRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "The auditor with the new access end date",
      content: { "application/json": { schema: AuditorSchema } },
    },
    400: {
      description:
        "End date in the past or beyond the organization's maximum (AUDITOR_ACCESS_END_IN_PAST, AUDITOR_ACCESS_END_TOO_FAR)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No auditor with this user id in the organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Kiosk access (TIM-010)
registry.registerPath({
  method: "delete",
  path: "/v1/kiosks/invitations/{id}",
  summary: "Cancel a pending kiosk invitation (audit-logged)",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Invitation cancelled",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No pending kiosk invitation with this id",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/kiosks",
  summary: "List the organization's kiosks and their access end dates",
  responses: {
    200: {
      description: "Kiosks of the organization",
      content: { "application/json": { schema: AuditorListResponseSchema } },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/kiosks/{userId}/access",
  summary:
    "Move an kiosk's access end date or revoke access now (audit-logged)",
  request: {
    params: z.object({ userId: z.guid() }),
    body: {
      content: {
        "application/json": { schema: UpdateAuditorAccessRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "The kiosk with the new access end date",
      content: { "application/json": { schema: AuditorSchema } },
    },
    400: {
      description:
        "End date in the past or beyond the organization's maximum (AUDITOR_ACCESS_END_IN_PAST, AUDITOR_ACCESS_END_TOO_FAR)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not an organization admin",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No kiosk with this user id in the organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Leave & Time off (M2)
registry.registerPath({
  method: "get",
  path: "/v1/leave/types",
  summary: "List leave types configured for organization",
  responses: {
    200: {
      description: "List of leave types",
      content: { "application/json": { schema: z.array(LeaveTypeSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/types",
  summary: "Create a new leave type",
  request: {
    body: {
      content: { "application/json": { schema: CreateLeaveTypeRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Leave type created",
      content: { "application/json": { schema: LeaveTypeSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/leave/balance",
  summary: "Get current employee leave balance and ledger history",
  request: { query: LeaveBalanceQuerySchema },
  responses: {
    200: {
      description: "Balance summary and ledger timeline",
      content: { "application/json": { schema: LeaveBalanceSummarySchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/leave/requests",
  summary:
    "List leave requests in the caller's scope, newest start date first, one page at a time (pageSize at most and by default 100; a full page means there may be more). mine=true lists only the caller's own requests, whatever their role",
  request: { query: ListLeaveRequestsQuerySchema },
  responses: {
    200: {
      description: "List of leave requests",
      content: { "application/json": { schema: z.array(LeaveRequestSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/requests",
  summary: "Submit a new leave request",
  request: {
    body: {
      content: { "application/json": { schema: CreateLeaveRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Leave request submitted",
      content: { "application/json": { schema: LeaveRequestSchema } },
    },
    400: problem(
      "Validation error, INVALID_DATES for an inverted or impossible date range, ZERO_DAYS, or INSUFFICIENT_BALANCE when the request does not fit the balance left after the employee's pending requests and the policy does not allow a negative balance",
    ),
    409: {
      description:
        "OVERLAPPING_REQUEST, or coverage policy not configured or unverifiable",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/requests/{id}/decide",
  summary: "Approve or reject a pending leave request",
  request: {
    body: {
      content: { "application/json": { schema: DecideLeaveRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Leave request status updated",
      content: { "application/json": { schema: LeaveRequestSchema } },
    },
    409: problem(
      "ALREADY_DECIDED, or INSUFFICIENT_BALANCE when approving would overdraw a balance whose policy does not allow a negative balance",
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/requests/{id}/cancel",
  summary: "Cancel a leave request with compensating ledger reversal",
  responses: {
    200: {
      description: "Leave request cancelled",
      content: { "application/json": { schema: LeaveRequestSchema } },
    },
    403: problem("Not the requester and not an administrator"),
    404: problem("Leave request not found"),
    409: problem(
      "INVALID_REQUEST_STATE: the request is already rejected or cancelled. LEAVE_ALREADY_STARTED: the requester cannot cancel approved leave whose start date has been reached (a pending request can always be withdrawn); an organization-wide approver other than the requester can",
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/adjust",
  summary: "HR manual balance adjustment on behalf of employee (audited)",
  request: {
    body: {
      content: { "application/json": { schema: AdjustBalanceRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Compensating ledger entry created",
      content: { "application/json": { schema: LeaveLedgerEntrySchema } },
    },
  },
});

// LEA-002: leave policies (admin)
registry.registerPath({
  method: "get",
  path: "/v1/leave/policies",
  summary: "List leave policies (admin)",
  responses: {
    200: {
      description: "Leave policies of the organization",
      content: { "application/json": { schema: z.array(LeavePolicySchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/leave/policies",
  summary: "Create a leave policy (admin, audited)",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateLeavePolicyRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Leave policy created",
      content: { "application/json": { schema: LeavePolicySchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/leave/policies/{id}",
  summary:
    "Set or clear a leave policy's full-time week for part-time proration (admin, audited)",
  request: {
    params: z.object({ id: z.guid() }),
    body: {
      content: {
        "application/json": { schema: UpdateLeavePolicyRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Leave policy updated",
      content: { "application/json": { schema: LeavePolicySchema } },
    },
  },
});

// LEA-007: blackout periods
registry.registerPath({
  method: "post",
  path: "/v1/leave/blackouts",
  summary:
    "Create a blackout period (org-wide: org.write; a department: org.write or its lead with approve scope; audited)",
  request: {
    body: {
      content: { "application/json": { schema: CreateBlackoutPeriodSchema } },
    },
  },
  responses: {
    201: {
      description: "Blackout period created",
      content: { "application/json": { schema: BlackoutPeriodSchema } },
    },
    400: {
      description: "Invalid body, including an end date before the start date",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Caller may not manage blackouts for this scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Department not found in the organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/leave/blackouts/{id}",
  summary: "Remove a blackout period (same rule as create; audited)",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Blackout period removed",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    403: {
      description: "Caller may not manage blackouts for this scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No blackout period with this id in the organization",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// LEA-008: approval delegations
registry.registerPath({
  method: "post",
  path: "/v1/leave/delegations",
  summary:
    "Delegate the caller's leave approvals (approvers only; never to yourself; audited)",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateApprovalDelegationSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Delegation created",
      content: { "application/json": { schema: ApprovalDelegationSchema } },
    },
    400: {
      description: "Invalid body, including an end date before the start date",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "Caller's role does not approve leave for others (leave.request.approve beyond self)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description:
        "Delegate not found in the organization (DELEGATE_NOT_FOUND), or the caller has no employee profile (EMPLOYEE_NOT_FOUND)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description: "The delegate is the caller (SELF_DELEGATION)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Calendar (M2)
registry.registerPath({
  method: "get",
  path: "/v1/calendar/holidays",
  summary: "Get holidays for location and year",
  responses: {
    200: {
      description: "List of holidays",
      content: { "application/json": { schema: z.array(HolidaySchema) } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/calendar/team-absences",
  summary:
    "Get team absence schedule respecting GDPR privacy rules, for roles holding leave.request.read at any scope. The range defaults to today and the next 30 days and covers at most 366 days. departmentId and groupId also match secondary memberships that overlap the absence (ORG-007)",
  request: { query: TeamAbsencesQuerySchema },
  responses: {
    200: {
      description: "Team absence schedule",
      content: { "application/json": { schema: z.array(TeamAbsenceSchema) } },
    },
    400: problem(
      "INVALID_DATE_RANGE: impossible dates, end before start, or more than 366 days",
    ),
    403: problem("The role holds no leave.request.read (external auditor)"),
  },
});

// Calendar subscription URLs (LEA-009)
registry.registerPath({
  method: "get",
  path: "/v1/calendar/subscription",
  summary:
    "Whether the caller has a secret calendar subscription URL, when it was created and last fetched. Never returns the URL",
  responses: {
    200: {
      description: "Subscription status",
      content: {
        "application/json": { schema: CalendarSubscriptionSchema },
      },
    },
    403: problem("The role holds no leave.request.read (external auditor)"),
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/calendar/subscription",
  summary:
    "Creates the caller's secret calendar subscription URL, revoking any previous one. The URL is returned once; only a hash is stored. Audited (calendar.subscription.create). Browser sessions only",
  responses: {
    201: {
      description: "The new feed path, to make absolute with the API origin",
      content: {
        "application/json": { schema: CreatedCalendarSubscriptionSchema },
      },
    },
    403: problem("The role holds no leave.request.read (external auditor)"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/calendar/subscription",
  summary:
    "Revokes the caller's secret calendar subscription URL. Audited (calendar.subscription.revoke)",
  responses: {
    200: {
      description: "Revoked",
      content: {
        "application/json": {
          schema: z.object({ success: z.literal(true) }),
        },
      },
    },
    404: problem("SUBSCRIPTION_NOT_FOUND: the caller has no URL to revoke"),
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/calendar/subscription/{file}",
  summary:
    'iCalendar feed of a secret subscription URL, for calendar apps: no session, the secret in the path authenticates. Absences from 30 days ago to 90 days ahead that the owner\'s absence calendar shows, each as "<name> - Away". No public holidays',
  request: {
    params: z.object({
      file: z.string().openapi({ example: "lhrcal_<secret>.ics" }),
    }),
  },
  responses: {
    200: {
      description: "iCalendar (RFC 5545) feed",
      content: { "text/calendar": { schema: z.string() } },
    },
    404: problem(
      "FEED_NOT_FOUND: unknown, revoked or malformed URL, or the owner may no longer read the calendar",
    ),
  },
});

// Approvals inbox (LEA-004, LEA-008, TIM-003)
registry.registerPath({
  method: "get",
  path: "/v1/approvals/pending",
  summary:
    "Pending leave requests and time corrections the caller may decide, oldest submission first, at most 200 of each (`truncated` says more were waiting). Never includes the caller's own",
  responses: {
    200: {
      description: "Pending items, empty when the caller decides nothing",
      content: { "application/json": { schema: PendingApprovalsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Notifications (M2)
registry.registerPath({
  method: "get",
  path: "/v1/notifications",
  summary: "Get in-app notifications for authenticated user",
  request: { query: ListNotificationsQuerySchema },
  responses: {
    200: {
      description: "Notification list and unread count",
      content: {
        "application/json": { schema: NotificationListResponseSchema },
      },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/notifications/{id}/read",
  summary: "Mark notification as read",
  responses: {
    200: {
      description: "Notification updated",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

// Documents (M4)
registry.registerPath({
  method: "get",
  path: "/v1/documents",
  summary: "List accessible documents",
  description:
    "Newest first, one page at a time: `page` is 1-based and `pageSize` is at most and by default 100.",
  request: { query: ListDocumentsQuerySchema },
  responses: {
    200: {
      description: "List of documents",
      content: { "application/json": { schema: z.array(DocumentItemSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/documents",
  summary: "Upload a new document or version",
  description:
    "Optional `Idempotency-Key` header (8 to 128 letters, digits, `._:-`). Retrying the same key by the same uploader returns the document that key created (200) instead of storing a second copy; without a key every upload is stored (201).",
  request: {
    headers: z.object({
      "Idempotency-Key": z.string().optional(),
    }),
    body: {
      content: { "application/json": { schema: CreateDocumentRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Document uploaded",
      content: { "application/json": { schema: DocumentItemSchema } },
    },
    400: {
      description:
        "Invalid base64 (INVALID_BASE64) or file size/name (FILE_VALIDATION_ERROR)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    413: {
      description: "Request body too large (PAYLOAD_TOO_LARGE)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    415: {
      description:
        "File type not allowed, or its content does not match the declared type (UNSUPPORTED_MEDIA_TYPE)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description:
        "The employee, target department or target location is not in this organization (EMPLOYEE_NOT_FOUND, DEPARTMENT_NOT_FOUND, LOCATION_NOT_FOUND); nothing is stored",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "Invalid payload, or the malware scan flagged the file (MALWARE_DETECTED); nothing is stored",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    503: {
      description:
        "The malware scan is on but gave no verdict (MALWARE_SCAN_UNAVAILABLE); nothing is stored",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 30 uploads by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/documents/{id}/download",
  summary: "Download the current version of a document",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Decrypted document content",
      content: { "application/json": { schema: DocumentDownloadSchema } },
    },
    401: {
      description: "Authentication required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Document access is forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Document or file not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/documents/{id}/versions",
  summary: "Replace a document's file with a new version (DOC-001)",
  description:
    "Adds a version; earlier versions and their files are kept. Needs organization-scoped document.write.",
  request: {
    body: {
      content: {
        "application/json": { schema: ReplaceDocumentRequestSchema },
      },
    },
  },
  responses: {
    201: {
      description: "New version stored; the document with its latest version",
      content: { "application/json": { schema: DocumentItemSchema } },
    },
    400: {
      description:
        "Invalid base64 (INVALID_BASE64) or file size/name (FILE_VALIDATION_ERROR)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not allowed to replace documents (FORBIDDEN)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description:
        "Unknown, deleted or other-organization document; nothing is stored",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    415: {
      description:
        "File type not allowed or content mismatch (UNSUPPORTED_MEDIA_TYPE)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "Invalid payload, or the malware scan flagged the file (MALWARE_DETECTED)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    503: {
      description:
        "The malware scan gave no verdict (MALWARE_SCAN_UNAVAILABLE)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/documents/{id}/versions",
  summary: "List a document's versions, newest first (DOC-001)",
  description: "HR/admin only (organization-scoped document.write).",
  responses: {
    200: {
      description: "Versions",
      content: {
        "application/json": { schema: z.array(DocumentVersionItemSchema) },
      },
    },
    403: {
      description: "Not allowed to see the history (FORBIDDEN)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Unknown, deleted or other-organization document",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/documents/{id}/versions/{versionNumber}/download",
  summary: "Download one version of a document (DOC-001)",
  description: "HR/admin only (organization-scoped document.write); audited.",
  responses: {
    200: {
      description: "Decrypted file of that version",
      content: {
        "application/json": {
          schema: z.object({
            id: z.guid(),
            versionNumber: z.number().int(),
            filename: z.string(),
            mimeType: z.string(),
            sizeBytes: z.number().int(),
            fileDataBase64: z.string(),
          }),
        },
      },
    },
    403: {
      description: "Not allowed to see the history (FORBIDDEN)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Unknown document or version",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/documents/{id}",
  summary: "Soft delete a document",
  responses: {
    200: {
      description: "Document deleted",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/documents/payslips/bulk",
  summary: "Bulk upload payslips with auto-matching",
  request: {
    body: {
      content: {
        "application/json": { schema: BulkPayslipUploadRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Bulk payslip processing report",
      content: { "application/json": { schema: BulkPayslipReportSchema } },
    },
    503: {
      description:
        "The malware scan is on but gave no verdict (MALWARE_SCAN_UNAVAILABLE); nothing is stored. Files the scan flags are reported as rejected",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 20 bulk requests by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Checklists & Lifecycle (M4)
registry.registerPath({
  method: "get",
  path: "/v1/checklists/templates",
  summary: "List checklist templates available for assignment",
  request: { query: ListChecklistTemplatesQuerySchema },
  responses: {
    200: {
      description: "Checklist templates",
      content: {
        "application/json": { schema: z.array(ChecklistTemplateSchema) },
      },
    },
    403: {
      description: "Checklist assignment access is required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/checklists/templates",
  summary: "Create a checklist template",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateChecklistTemplateSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Checklist template created",
      content: { "application/json": { schema: ChecklistTemplateSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/checklists/instances",
  summary: "List checklist instances",
  request: { query: ListChecklistInstancesQuerySchema },
  responses: {
    200: {
      description: "Checklist instances",
      content: {
        "application/json": { schema: z.array(ChecklistInstanceSchema) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/checklists/instances",
  summary: "Instantiate a checklist for employee",
  request: {
    body: {
      content: { "application/json": { schema: InstantiateChecklistSchema } },
    },
  },
  responses: {
    201: {
      description: "Checklist instance created",
      content: { "application/json": { schema: ChecklistInstanceSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/checklists/tasks/{id}",
  summary: "Toggle checklist task completion status",
  request: {
    body: {
      content: {
        "application/json": { schema: z.object({ isCompleted: z.boolean() }) },
      },
    },
  },
  responses: {
    200: {
      description: "Task updated",
      content: {
        "application/json": { schema: z.record(z.string(), z.unknown()) },
      },
    },
  },
});

// Employee Bulk Import (M4)
registry.registerPath({
  method: "post",
  path: "/v1/employees/import",
  summary: "Atomic CSV employee import with validation",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            csvContent: z.string(),
            dryRun: z.boolean().default(false),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Import report",
      content: {
        "application/json": { schema: EmployeeImportValidationResponseSchema },
      },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 10 imports (dry runs included) by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// GDPR DSR Export (M4)
registry.registerPath({
  method: "get",
  path: "/v1/employees/{id}/dsr-export",
  summary: "Export all personal data for employee under GDPR Art. 15/20",
  responses: {
    200: {
      description: "Full machine-readable DSR export",
      content: {
        "application/json": { schema: DataSubjectExportResponseSchema },
      },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 5 data-subject exports by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/corrections",
  summary: "List time corrections in the caller's scope (TIM-003)",
  description:
    "Newest first, one page at a time: `page` is 1-based and `pageSize` is at most and by default 100. Employees see their own, managers their own and their direct reports', HR and admins everyone's.",
  request: { query: ListTimeCorrectionsQuerySchema },
  responses: {
    200: {
      description: "One page of corrections",
      content: {
        "application/json": { schema: z.array(TimeCorrectionItemSchema) },
      },
    },
    400: problem("Invalid query"),
    401: problem("Unauthorized"),
    403: problem("Employee outside the caller's scope"),
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/time/timesheet",
  summary: "Get a configured employee timesheet",
  description:
    "TIM-004: when the range lies within one calendar month that is currently closed for the employee, the response carries `closure` (close instant, frozen totals, and the time events recorded in that month after the close). Corrections after a close are flagged there, never blocked. A range spanning more than one month never carries `closure`.",
  request: { query: TimesheetQuerySchema },
  responses: {
    200: {
      description: "Timesheet",
      content: {
        "application/json": { schema: PeriodTimesheetResponseSchema },
      },
    },
    409: {
      description: "Schedule rule not configured",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/time/events",
  summary: "The caller's own punches on one local day (TIM-003)",
  description:
    "Effective punches (earlier corrections applied) of the signed-in employee on `date` in their business time zone, so a correction request can reference the punch it replaces through `refEventId`. Self only; auditors have no time record.",
  request: { query: DayTimeEventsQuerySchema },
  responses: {
    200: {
      description: "The day's punches in time order",
      content: {
        "application/json": { schema: DayTimeEventsResponseSchema },
      },
    },
    400: {
      description: "Invalid date",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Role without an own time record",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "EMPLOYEE_NOT_FOUND: no employee record for the caller",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/time/export",
  summary:
    "Labour Inspectorate working-time record (TIM-006) for one employee or the organization, as JSON, CSV or PDF",
  description:
    "Every format carries the same export id and content hash (SHA-256 of the CSV body, every line before the final `# sha256=` line, without the BOM), also sent as the X-Export-Id and X-Content-SHA256 headers. Each employee's days and clock times are in that employee's time zone (location, else organization), named on every row; the header zone is the organization's. The last column (and `rowsEmployed` in JSON) flags whether the day falls inside one of the employee's employment periods: a day outside them expects 0 minutes, so its difference equals the recorded work, which is still listed. Each successful export is written to the audit log (ADM-002). Limited to 10 requests per minute per user and client address.",
  request: { query: OfficialExportQuerySchema },
  responses: {
    200: {
      description:
        "Inspection export. Headers: X-Export-Id, X-Content-SHA256, Cache-Control: no-store; csv and pdf are sent as attachments.",
      content: {
        "application/json": { schema: OfficialExportResponseSchema },
        "text/csv": { schema: z.string() },
        "application/pdf": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    400: {
      description:
        "Invalid query (dates, period over 366 days, format or locale)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Employee or organization outside the caller's scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Employee not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "Schedule rule not configured for a day the employee is employed (employee scope)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "EXPORT_TOO_LARGE: organization export over OFFICIAL_EXPORT_MAX_EMPLOYEE_DAYS (employees × days); request a shorter period. When the export fits OFFICIAL_EXPORT_ASYNC_MAX_EMPLOYEE_DAYS the problem also carries `asyncAvailable: true` and `employeeDays`: queue it with POST /v1/time/exports.",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/time/closures",
  summary: "Close a month's timesheets (TIM-004)",
  description:
    "Requires time.period.close (admin, organization scope). Only a month that has ended in the organization time zone can be closed. Snapshots the month's timesheet totals (local calendar days in each employee's business time zone) for every listed employee, or by default every employee in scope employed during the month. A month already closed is reported as already_closed (idempotent); an employee without a schedule for every day is reported as schedule_not_configured and the others are still closed. Each close writes a time.period.close audit entry (ids only). At most 1000 employees per request.",
  request: {
    body: {
      content: {
        "application/json": { schema: CloseTimesheetPeriodRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "Per-employee result",
      content: {
        "application/json": { schema: CloseTimesheetPeriodResponseSchema },
      },
    },
    400: {
      description: "Invalid month or employee ids",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description:
        "No time.period.close permission, or an employee outside scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Employee not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "PERIOD_NOT_ENDED (the current or a future month) or CLOSE_TOO_LARGE",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/time/closures/reopen",
  summary: "Reopen one employee's closed month (TIM-004)",
  description:
    "Requires time.period.close. Appends a reopen with the mandatory reason; the closure history is never edited. Writes a time.period.reopen audit entry (ids only, not the reason).",
  request: {
    body: {
      content: {
        "application/json": { schema: ReopenTimesheetPeriodRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "The month's new state",
      content: { "application/json": { schema: TimesheetClosureItemSchema } },
    },
    400: {
      description: "Invalid month, employee id or missing reason",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "No time.period.close permission, or employee outside scope",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Employee not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "PERIOD_NOT_CLOSED",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/closures",
  summary: "Closure state of a month (TIM-004)",
  description:
    "Requires time.period.close. The newest close or reopen of every employee in scope with a closure history for the month.",
  request: { query: TimesheetClosuresQuerySchema },
  responses: {
    200: {
      description: "Closure state per employee",
      content: {
        "application/json": { schema: TimesheetClosuresResponseSchema },
      },
    },
    400: {
      description: "Invalid month",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "No time.period.close permission",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/export/employees",
  summary:
    "Employees the caller may export (TIM-006, TIM-008) for a period, for the export's employee picker",
  description:
    "Requires time.record.read at any scope. Organization scope (admin, auditor) lists every employee of the organization employed during the period (the same set as an organization export); reports scope (manager) lists self and direct reports; self scope lists only the caller. Id and display name only, sorted by name. A caller with organization-wide time access but no employee.read (an inspector) gets one inspector.export_picker_access audit entry per call (TIM-008). Limited to 60 requests per minute per user and client address.",
  request: { query: ExportEmployeesQuerySchema },
  responses: {
    200: {
      description: "Employees in the caller's scope",
      content: {
        "application/json": { schema: ExportEmployeesResponseSchema },
      },
    },
    400: {
      description: "Invalid dates or period over 366 days",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "No time.record.read permission",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/time/exports",
  summary:
    "Queue a background organization export (TIM-006, issue #38) as CSV or PDF",
  description:
    "For organization exports larger than the synchronous cap (GET /v1/time/export answers 422 with asyncAvailable). Requires organization-wide time.record.read (admin, auditor). The worker builds the document with the same builder as the synchronous export (same content hash rule, generation time = when it runs) and stores the file; the requester is notified in-app and downloads it until it expires (7 days by default). At most one queued or running export per user and 3 per organization. Limited to 30 requests per minute per user and client address (shared by every /v1/time/exports route).",
  request: {
    body: {
      content: { "application/json": { schema: TimeExportJobRequestSchema } },
    },
  },
  responses: {
    202: {
      description: "Queued. Location: the export's status URL.",
      content: { "application/json": { schema: TimeExportJobSchema } },
    },
    400: {
      description:
        "Invalid body (dates, period over 366 days, format other than csv or pdf, locale, unknown fields)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "No organization-wide time.record.read",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "EXPORT_IN_PROGRESS: the caller already has an export queued or running, or the organization has 3",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "EXPORT_TOO_LARGE over OFFICIAL_EXPORT_ASYNC_MAX_EMPLOYEE_DAYS, or EXPORT_EMPTY when nobody is employed during the period",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/exports",
  summary: "The caller's background exports (TIM-006), newest first",
  description:
    "Only exports the caller requested, the 20 newest. Requires organization-wide time.record.read.",
  responses: {
    200: {
      description: "The caller's exports",
      content: {
        "application/json": { schema: TimeExportJobListResponseSchema },
      },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "No organization-wide time.record.read",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/exports/{id}",
  summary: "Status of one background export (TIM-006)",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "The export",
      content: { "application/json": { schema: TimeExportJobSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description:
        "EXPORT_NOT_FOUND: no such export, not the caller's, another tenant's, or the caller no longer holds organization-wide time access",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/time/exports/{id}/download",
  summary: "Download a finished background export (TIM-006)",
  description:
    "Only the requester, while they still hold organization-wide time.record.read. Same body and headers as GET /v1/time/export in that format (X-Export-Id, X-Content-SHA256, Content-Disposition, Cache-Control: no-store; CSV with a UTF-8 BOM that is not hashed). Every download writes a time.export.download audit entry (TIM-008 access logging, ids only).",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "The stored file",
      content: {
        "text/csv": { schema: z.string() },
        "application/pdf": { schema: z.string().openapi({ format: "binary" }) },
      },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description:
        "EXPORT_NOT_FOUND: no such export, not the caller's, another tenant's, or the caller no longer holds organization-wide time access",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "EXPORT_NOT_READY: queued, running or failed",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    410: {
      description:
        "EXPORT_EXPIRED: the file was deleted at expiry; request a new export",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description: "RATE_LIMIT_EXCEEDED, with a Retry-After header",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/schedules/assignments",
  summary: "Assign an explicit weekly schedule to an employee",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateScheduleAssignmentSchema },
      },
    },
  },
  responses: {
    201: {
      description:
        "Schedule assigned. When it starts after the employee's open-ended assignment, that one now ends the day before (`previousEffectiveTo`).",
      content: {
        "application/json": { schema: CreateScheduleAssignmentResponseSchema },
      },
    },
    400: {
      description: "Invalid schedule",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "Employee not found",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description:
        "SCHEDULE_OVERLAP: the start is on or before the start of the employee's latest assignment, or inside a closed one. SCHEDULE_PERIOD_CLOSED: the start falls in a month already closed for the employee (TIM-004)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Reports & Insights (M5)
registry.registerPath({
  method: "get",
  path: "/v1/reports/headcount",
  summary: "Get an administrator-only headcount report",
  description:
    "ORG-007: with `groupBy`, the response carries `breakdown`: headcount and FTE per department (`basis` primary, the default, or membership) or per project and area (membership basis only), on the period end date. On the membership basis one person can count in several rows (`totalsOverlap`).",
  request: { query: HeadcountReportQuerySchema },
  responses: {
    200: {
      description: "Headcount metrics",
      content: {
        "application/json": { schema: HeadcountReportResponseSchema },
      },
    },
    400: {
      description: "Invalid dates, groupBy or basis",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "Employment data is incomplete",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/audit",
  summary:
    "The organization's audit log, newest first (ADM-002): up to `limit` rows (default 50, at most 100) per page; send the last row's `cursor` to read older entries. `from`/`to` are calendar days in the organization's time zone. Admins and auditors only (audit.read)",
  request: { query: ListAuditLogQuerySchema },
  responses: {
    200: {
      description: "Audit log rows",
      content: { "application/json": { schema: AuditLogListResponseSchema } },
    },
    400: {
      description: "Invalid filter",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden: requires audit.read (admin or auditor)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/audit/chain-status",
  summary:
    "Newest daily verification of the organization's audit-log hash chain (ADM-002): status, links checked and problem counts per kind, or null before the first run. Admins and auditors only (audit.read)",
  responses: {
    200: {
      description: "Newest verification result",
      content: {
        "application/json": { schema: AuditChainStatusResponseSchema },
      },
    },
    401: {
      description: "Not authenticated",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden: requires audit.read (admin or auditor)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/audit/export",
  summary:
    "Download every audit log entry the filters match as CSV, streamed (ADM-002). Same filters as GET /v1/audit, no page size. Audited as audit.export (inspector.audit_log_export for an auditor) with filter ids, dates and row count only",
  request: { query: ExportAuditLogQuerySchema },
  responses: {
    200: {
      description: "Audit log CSV",
      content: { "text/csv": { schema: z.string() } },
    },
    400: {
      description: "Invalid filter",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden: requires audit.read (admin or auditor)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/reports/headcount/export",
  summary: "Download an administrator-only headcount report as CSV",
  description:
    "ORG-007: with `groupBy`, one row per department or group (`as_of,basis,totals_overlap,group_type,group_id,group_name,headcount,fte`) instead of the period summary.",
  request: { query: HeadcountReportQuerySchema },
  responses: {
    200: {
      description: "Headcount CSV",
      content: { "text/csv": { schema: z.string() } },
    },
    400: {
      description: "Invalid dates, groupBy or basis",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "Employment data is incomplete",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 10 report exports (headcount and gestoría together) by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});
registry.registerPath({
  method: "get",
  path: "/v1/reports/summary",
  summary:
    "Get the administrator-only HR summary (turnover, absences, overtime)",
  description:
    "RPT-001: turnover and leavers by reason group; absence rate over planned working days (working week minus location holidays, while employed) from approved leave requests, split by coarse category and by primary department; overtime as each employee's net balance against their schedule after holidays and absence days. Departments with fewer employees than REPORT_MIN_GROUP_SIZE (default 5) have their absence figures suppressed (null), with one more department suppressed when only one would be; the category split is null for an organization below the threshold. Personal access tokens are refused.",
  request: { query: ReportsSummaryQuerySchema },
  responses: {
    200: {
      description: "HR summary metrics",
      content: {
        "application/json": { schema: ReportsSummaryResponseSchema },
      },
    },
    400: {
      description: "Invalid or unordered dates",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not an administrator session",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "REPORT_DATA_INCOMPLETE: employment data is incomplete",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "REPORT_TOO_LARGE: more than 50,000 employee-days (employees × days)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/reports/gestoria/export",
  summary: "Download the administrator-only monthly gestoría export (RPT-002)",
  description:
    "One row per employee employed (or with recorded work) in `periodYearMonth`: by default period, NIF/NIE, surnames, name, contract type, calendar days employed, worked days, absent working days by coarse category (vacation, paid leave, sick, birth and childcare, unpaid, other) and overtime hours (net monthly balance against the schedule after holidays and absences). `columns` maps the export: comma-separated keys in order, each optionally renamed as `key:Label`. Time columns are empty for employees without a schedule. The DNI/NIE is decrypted only when the `nationalId` column is requested. Each export writes a `report.gestoria_export` audit entry. Capped at 50,000 employee-days; personal access tokens are refused.",
  request: { query: _GestoriaExportQuerySchema },
  responses: {
    200: {
      description: "RFC 4180 CSV (UTF-8 with BOM) or XLSX workbook",
      content: {
        "text/csv": { schema: z.string() },
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
    400: {
      description: "Invalid month, format or column mapping",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "Not an administrator session",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    409: {
      description: "REPORT_DATA_INCOMPLETE: employment dates are missing",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    422: {
      description:
        "REPORT_TOO_LARGE: more than 50,000 employee-days (employees × days)",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 10 report exports (headcount and gestoría together) by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Personal Access Tokens (M5)
registry.registerPath({
  method: "get",
  path: "/v1/tokens",
  summary: "List personal access tokens for authenticated user",
  responses: {
    200: {
      description: "List of PATs",
      content: {
        "application/json": { schema: z.array(PersonalAccessTokenSchema) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/tokens",
  summary: "Create a personal access token",
  request: {
    body: {
      content: {
        "application/json": { schema: CreatePersonalAccessTokenSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Token created (revealed once)",
      content: {
        "application/json": { schema: TokenCreatedResponseSchema },
      },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/tokens/{id}",
  summary: "Revoke a personal access token",
  responses: {
    200: {
      description: "Token revoked",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

// Sessions (AUTH-002): session-only, a personal access token gets 403.
registry.registerPath({
  method: "get",
  path: "/v1/auth/sessions",
  summary: "List the signed-in user's active sessions (AUTH-002)",
  responses: {
    200: {
      description: "Active sessions, newest first",
      content: {
        "application/json": { schema: ListSessionsResponseSchema },
      },
    },
    401: {
      description: "Not signed in",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "A personal access token cannot manage sessions",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/auth/sessions",
  summary:
    "Sign out everywhere: revoke every session of the user except the current one, in every organization (AUTH-002, audit-logged)",
  responses: {
    200: {
      description: "Number of sessions revoked",
      content: {
        "application/json": { schema: RevokeOtherSessionsResponseSchema },
      },
    },
    401: {
      description: "Not signed in",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "A personal access token cannot manage sessions",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/auth/sessions/{id}",
  summary:
    "Revoke one of the user's own sessions by id (AUTH-002, audit-logged). Revoking the current session signs the user out.",
  request: { params: z.object({ id: z.guid() }) },
  responses: {
    200: {
      description: "Session revoked",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
    401: {
      description: "Not signed in",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    403: {
      description: "A personal access token cannot manage sessions",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
    404: {
      description: "No session of this user with this id",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// Org Chart (ORG-004)
registry.registerPath({
  method: "get",
  path: "/v1/people/org-chart",
  summary: "Get organization hierarchy tree for org chart",
  responses: {
    200: {
      description: "Org chart tree hierarchy",
      content: { "application/json": { schema: OrgChartResponseSchema } },
    },
  },
});

// Custom Fields (ORG-005)
registry.registerPath({
  method: "get",
  path: "/v1/custom-fields",
  summary: "List custom field definitions visible to the caller",
  responses: {
    200: {
      description: "List of custom field definitions",
      content: {
        "application/json": { schema: z.array(CustomFieldDefinitionSchema) },
      },
    },
    403: {
      description: "Employee read access is required",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/custom-fields",
  summary: "Create custom field definition",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateCustomFieldDefinitionSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Custom field definition created",
      content: { "application/json": { schema: CustomFieldDefinitionSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/custom-fields/{id}",
  summary: "Delete custom field definition",
  responses: {
    200: {
      description: "Custom field definition deleted",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/v1/people/{id}/custom-fields",
  summary: "Get custom field values for an employee",
  responses: {
    200: {
      description: "Custom field values for employee",
      content: {
        "application/json": { schema: z.array(CustomFieldValueSchema) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/people/{id}/custom-fields",
  summary: "Set custom field value for an employee",
  request: {
    body: {
      content: { "application/json": { schema: SetCustomFieldValueSchema } },
    },
  },
  responses: {
    200: {
      description: "Custom field value updated",
      content: { "application/json": { schema: CustomFieldValueSchema } },
    },
  },
});

// Emergency Contacts (EMP-002)
registry.registerPath({
  method: "get",
  path: "/v1/people/{id}/emergency-contacts",
  summary: "List emergency contacts for employee",
  responses: {
    200: {
      description: "Emergency contacts list",
      content: {
        "application/json": { schema: z.array(EmergencyContactSchema) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/people/{id}/emergency-contacts",
  summary: "Add emergency contact for employee",
  request: {
    body: {
      content: {
        "application/json": { schema: CreateEmergencyContactSchema },
      },
    },
  },
  responses: {
    201: {
      description: "Emergency contact created",
      content: { "application/json": { schema: EmergencyContactSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/people/{id}/emergency-contacts/{contactId}",
  summary: "Delete emergency contact",
  responses: {
    200: {
      description: "Emergency contact deleted",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

// Kiosk badges (TIM-010): assigned by HR/admin, unique per organization
const employeeIdParam = z.object({ id: z.guid() });
const badgeErrors = {
  401: problem("Not signed in"),
  403: problem("Caller cannot write this employee"),
  404: problem("Employee not found"),
};
registry.registerPath({
  method: "put",
  path: "/v1/people/{id}/badge",
  summary: "Assign an employee's kiosk badge (employee.write)",
  request: {
    params: employeeIdParam,
    body: {
      content: { "application/json": { schema: SetEmployeeBadgeSchema } },
    },
  },
  responses: {
    200: {
      description: "Badge assigned",
      content: { "application/json": { schema: EmployeeBadgeResponseSchema } },
    },
    400: problem("Invalid badge format"),
    ...badgeErrors,
    409: problem("Badge already assigned in this organization (BADGE_TAKEN)"),
  },
});
registry.registerPath({
  method: "delete",
  path: "/v1/people/{id}/badge",
  summary: "Clear an employee's kiosk badge (employee.write)",
  request: { params: employeeIdParam },
  responses: {
    200: {
      description: "Badge cleared",
      content: { "application/json": { schema: EmployeeBadgeResponseSchema } },
    },
    ...badgeErrors,
  },
});

// Employee Self-Service (EMP-005)
registry.registerPath({
  method: "patch",
  path: "/v1/people/{id}/self-service",
  summary: "Self-service update of own employee contact details",
  request: {
    body: {
      content: { "application/json": { schema: SelfServiceUpdateSchema } },
    },
  },
  responses: {
    200: {
      description: "Employee profile updated via self-service",
      content: { "application/json": { schema: EmployeeProfileSchema } },
    },
  },
});

// Outbound Webhooks (ADM-006)
registry.registerPath({
  method: "get",
  path: "/v1/webhooks",
  summary: "List all webhooks configured for the organization",
  responses: {
    200: {
      description: "List of webhooks",
      content: { "application/json": { schema: z.array(WebhookItemSchema) } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/webhooks",
  summary: "Create a new outbound webhook subscription",
  request: {
    body: {
      content: { "application/json": { schema: CreateWebhookRequestSchema } },
    },
  },
  responses: {
    201: {
      description: "Webhook subscription created",
      content: { "application/json": { schema: WebhookItemSchema } },
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/v1/webhooks/{id}",
  summary: "Update an outbound webhook subscription",
  request: {
    body: {
      content: { "application/json": { schema: UpdateWebhookRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Webhook updated",
      content: { "application/json": { schema: WebhookItemSchema } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/v1/webhooks/{id}",
  summary: "Delete an outbound webhook subscription",
  responses: {
    200: {
      description: "Webhook deleted",
      content: {
        "application/json": { schema: z.object({ success: z.boolean() }) },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/v1/webhooks/{id}/test",
  summary: "Trigger a test ping event to the webhook target URL",
  responses: {
    200: {
      description: "Webhook test result",
      content: { "application/json": { schema: TestWebhookResponseSchema } },
    },
    429: {
      description:
        "RATE_LIMIT_EXCEEDED: more than 10 webhook tests by this user in a minute; Retry-After gives the seconds to wait",
      content: { "application/problem+json": { schema: ProblemDetailsSchema } },
    },
  },
});

// The API version is the product version, which `pnpm release:prepare` sets
// in every package.json; reading it here keeps the document in step.
const contractsPackage: unknown = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf-8"),
);
const apiVersion = z
  .object({ version: z.string().min(1) })
  .parse(contractsPackage).version;

const generator = new OpenApiGeneratorV31(registry.definitions);
const openApiDoc = generator.generateDocument({
  openapi: "3.1.0",
  info: {
    title: "LibreHR REST API",
    version: apiVersion,
    description:
      "LibreHR REST API contracts generated from Zod schemas. When an organization requires " +
      "two-factor authentication (AUTH-003), every authenticated route except GET /v1/me, " +
      "/v1/auth/* and the public sign-in routes answers 403 TWO_FACTOR_ENROLMENT_REQUIRED " +
      "for an account without TOTP; a personal access token of such an account is refused " +
      "on every route.",
  },
  // Relative: each self-hosted instance serves this document from its own
  // origin, so there is no fixed server address to advertise.
  servers: [
    { url: "/", description: "The LibreHR instance serving this document" },
  ],
});

const generatedDir = path.resolve(__dirname, "../generated");
if (!fs.existsSync(generatedDir)) {
  fs.mkdirSync(generatedDir, { recursive: true });
}

// 1. Output openapi.json
fs.writeFileSync(
  path.join(generatedDir, "openapi.json"),
  JSON.stringify(openApiDoc, null, 2),
  "utf-8",
);

// 2. Output typed client
const clientTs = `/**
 * LibreHR API Typed Client
 * Auto-generated by scripts/generate-openapi.ts. Do not edit manually.
 */

import type {
  EmailVerificationConfirm,
  EmailVerificationRequest,
  LoginEmailChangeConfirm,
  LoginEmailChangeRequest,
  LoginEmailChangeResponse,
  PasswordResetConfirm,
  PasswordResetRequest,
  SignInRequest,
  SignInResult,
  SessionResponse,
  MeResponse,
  TwoFactorSetupResponse,
  TwoFactorEnableRequest,
  TwoFactorEnableResponse,
  TwoFactorVerifyRequest,
  OrgSecuritySettings,
  UpdateOrgSecuritySettings,
  SsoConfig,
  SaveSsoConfigRequest,
  SsoAuthorizeRequest,
  SsoAuthorizeResponse,
} from '../src/auth.js';
import type { RetentionSettings, RetentionSettingsPatch } from '../src/retention.js';
import type { WorkingTimePolicyPatch, WorkingTimePolicySettings } from '../src/working-time-policy.js';
import type { EditionResponse } from '../src/edition.js';
import type {
  OrganizationResponse,
  Department,
  DepartmentCoverage,
  CreateDepartmentRequest,
  Location,
  LegalEntityOption,
  CreateLegalEntityRequest,
  CreateLocationRequest,
  UpdateLocationRequest,
  SetupWizardRequest,
} from '../src/org.js';
import type {
  ListEmployeesQuery,
  ListEmployeesResponse,
  EmployeeProfile,
  CreateEmployeeRequest,
  UpdateEmployeeRequest,
  TerminateEmployeeRequest,
  RevealFieldResponse,
  SelfServiceUpdate,
} from '../src/employees.js';
import type { EmploymentPeriod, CreateEmploymentPeriod } from '../src/employment-history.js';
import type {
  OrgGroup,
  ListOrgGroupsQuery,
  CreateOrgGroupRequest,
  UpdateOrgGroupRequest,
} from '../src/org-groups.js';
import type {
  EmployeeMembership,
  EmployeeMembershipWriteResponse,
  CreateEmployeeMembershipRequest,
  UpdateEmployeeMembershipRequest,
  EndEmployeeMembershipRequest,
} from '../src/memberships.js';
import type {
  CreateInvitationRequest,
  InvitationResponse,
  InvitationDetails,
  AcceptInvitationRequest,
  AcceptInvitationResponse,
  ResendInvitationResponse,
} from '../src/invitations.js';
import type {
  Auditor,
  AuditorListResponse,
  UpdateAuditorAccessRequest,
} from '../src/auditor-access.js';
import type { AuditChainStatusResponse, AuditLogListResponse } from '../src/audit.js';
import type {
  LeaveType,
  CreateLeaveTypeRequest,
  LeaveBalanceSummary,
  LeaveLedgerEntry,
  LeaveRequest,
  CreateLeaveRequest,
  DecideLeaveRequest,
  AdjustBalanceRequest,
  LeavePolicy,
  CreateLeavePolicyRequest,
  UpdateLeavePolicyRequest,
  Holiday,
  CreateHolidayRequest,
  SeedStatutoryHolidaysRequest,
  TeamAbsence,
  BlackoutPeriod,
  CreateBlackoutPeriod,
  ApprovalDelegation,
  CreateApprovalDelegation,
} from '../src/leave.js';
import type {
  CalendarSubscription,
  CreatedCalendarSubscription,
} from '../src/calendar-subscription.js';
import type {
  ShiftTemplate,
  CreateShiftTemplateRequest,
  ShiftPattern,
  CreateShiftPatternRequest,
  ShiftAssignment,
  AssignShiftsRequest,
  GenerateRosterRequest,
  ShiftSwap,
  CreateShiftSwapRequest,
  DecideShiftSwapRequest,
} from '../src/shifts.js';
import type {
  AssignShiftsResponse,
  GenerateRosterResponse,
  DecideShiftSwapResponse,
} from '../src/working-time-warnings.js';
import type {
  NotificationListResponse,
} from '../src/notifications.js';
import type {
  TimeEvent,
  CreateScheduleAssignment,
  CreateScheduleAssignmentResponse,
  ClockRequest,
  ClockStatusResponse,
  PeriodTimesheetResponse,
  CreateTimeCorrection,
  DecideTimeCorrection,
  TimeCorrectionItem,
  OfficialExportResponse,
  ExportEmployeesResponse,
  KioskClockRequest,
  KioskClockResponse,
  SetEmployeePin,
  TimeBankRecord,
  TimeBankSummary,
  CreateTimeBankEntry,
} from '../src/time.js';
import type { DayTimeEventsResponse } from '../src/time-day-events.js';
import type {
  SetEmployeeBadge,
  EmployeeBadgeResponse,
} from '../src/kiosk-badge.js';
import type {
  TimeExportJobRequest,
  TimeExportJob,
  TimeExportJobListResponse,
} from '../src/time-export-jobs.js';
import type {
  CloseTimesheetPeriodRequest,
  CloseTimesheetPeriodResponse,
  ReopenTimesheetPeriodRequest,
  TimesheetClosureItem,
  TimesheetClosuresResponse,
} from '../src/time-closures.js';
import type { PendingApprovals } from '../src/approvals.js';
import type {
  DocumentItem,
  CreateDocumentRequest,
  ReplaceDocumentRequest,
  DocumentDownload,
  DocumentVersionItem,
  BulkPayslipReport,
  BulkPayslipUploadRequest,
  DocumentTemplate,
  CreateDocumentTemplate,
  RenderDocumentTemplateRequest,
  RenderDocumentTemplateResponse,
} from '../src/documents.js';
import type {
  ChecklistTemplate,
  CreateChecklistTemplate,
  ChecklistInstance,
  InstantiateChecklist,
  EmployeeImportValidationResponse,
  DataSubjectExportResponse,
} from '../src/lifecycle.js';
import type { HeadcountReportResponse } from '../src/reports.js';
import type { ReportsSummaryResponse } from '../src/reports-summary.js';
import type {
  PersonalAccessTokenItem,
  CreatePersonalAccessToken,
  TokenCreatedResponse,
} from '../src/tokens.js';
import type { ListSessionsResponse, RevokeOtherSessionsResponse } from '../src/sessions.js';
import type { TwoFactorResetResponse } from '../src/two-factor-reset.js';
import type {
  CustomFieldDefinition,
  CreateCustomFieldDefinition,
  CustomFieldValue,
  SetCustomFieldValue,
} from '../src/custom-fields.js';
import type {
  EmergencyContact,
  CreateEmergencyContact,
} from '../src/emergency-contacts.js';
import type {
  OrgChartResponse,
} from '../src/org-chart.js';
import type {
  WebhookItem,
  CreateWebhookRequest,
  UpdateWebhookRequest,
  TestWebhookResponse,
} from '../src/webhooks.js';
import type { ProblemDetails } from '../src/errors.js';

export interface ApiClientOptions {
  baseUrl: string;
  fetchFn?: typeof fetch | undefined;
  getHeaders?: (() => Record<string, string> | Promise<Record<string, string>>) | undefined;
}

export class LibreHrApiClient {
  private baseUrl: string;
  private fetchFn: typeof fetch;
  private getHeaders?: (() => Record<string, string> | Promise<Record<string, string>>) | undefined;

  constructor(options: ApiClientOptions) {
    // A loop, not a trailing-slash regex: that is quadratic on long "/" runs.
    let end = options.baseUrl.length;
    while (end > 0 && options.baseUrl[end - 1] === '/') end -= 1;
    this.baseUrl = options.baseUrl.slice(0, end);
    this.fetchFn = options.fetchFn ?? fetch;
    this.getHeaders = options.getHeaders;
  }

  /**
   * A client whose requests are cancelled when \`signal\` aborts, e.g. when
   * the screen that asked is closed. The original client is not changed.
   */
  withSignal(signal: AbortSignal): LibreHrApiClient {
    const fetchFn = this.fetchFn;
    return new LibreHrApiClient({
      baseUrl: this.baseUrl,
      fetchFn: (input, init) => fetchFn(input, { ...init, signal }),
      getHeaders: this.getHeaders,
    });
  }

  private async request<T>(path: string, init?: RequestInit, responseType: boolean | 'blob' = false): Promise<T> {
    const extraHeaders = this.getHeaders ? await this.getHeaders() : {};
    const res = await this.fetchFn(\`\${this.baseUrl}\${path}\`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...extraHeaders,
        ...init?.headers,
      },
    });

    if (!res.ok) {
      let problem: ProblemDetails;
      try {
        problem = (await res.json()) as ProblemDetails;
      } catch {
        problem = {
          type: 'about:blank',
          title: res.statusText,
          status: res.status,
        };
      }
      throw problem;
    }

    if (responseType === 'blob') return res.blob() as Promise<T>;
    return (responseType ? res.text() : res.json()) as Promise<T>;
  }

  async health(): Promise<{ status: string }> {
    return this.request<{ status: string }>('/healthz');
  }

  async ready(): Promise<{ status: string }> {
    return this.request<{ status: string }>('/readyz');
  }

  async signIn(data: SignInRequest): Promise<SignInResult> {
    return this.request<SignInResult>('/v1/auth/sign-in', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // AUTH-001: always resolves for a well-formed email, account or not.
  async requestPasswordReset(data: PasswordResetRequest): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/password-reset', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async confirmPasswordReset(data: PasswordResetConfirm): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/password-reset/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // AUTH-001: emails a verification link to the signed-in account.
  async requestEmailVerification(data: EmailVerificationRequest = {}): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/email-verification', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // AUTH-001: works without a session, so the link opens on any device.
  async confirmEmailVerification(data: EmailVerificationConfirm): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/email-verification/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async requestLoginEmailChange(data: LoginEmailChangeRequest): Promise<LoginEmailChangeResponse> {
    return this.request<LoginEmailChangeResponse>('/v1/me/email', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async confirmLoginEmailChange(data: LoginEmailChangeConfirm): Promise<LoginEmailChangeResponse> {
    return this.request<LoginEmailChangeResponse>('/v1/me/email/confirm', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Revokes the current session server-side and clears the session cookie.
  async signOut(): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/sign-out', {
      method: 'POST',
    });
  }

  async getMe(): Promise<MeResponse> {
    return this.request<MeResponse>('/v1/me');
  }

  // Editions (LIC-001)
  async getEdition(): Promise<EditionResponse> {
    return this.request<EditionResponse>('/v1/edition');
  }

  async getOrganization(): Promise<OrganizationResponse> {
    return this.request<OrganizationResponse>('/v1/org');
  }

  async listEmployees(query?: ListEmployeesQuery): Promise<ListEmployeesResponse> {
    const searchParams = new URLSearchParams();
    if (query?.search) searchParams.set('search', query.search);
    if (query?.departmentId) searchParams.set('departmentId', query.departmentId);
    if (query?.groupId) searchParams.set('groupId', query.groupId);
    if (query?.membership) searchParams.set('membership', query.membership);
    if (query?.locationId) searchParams.set('locationId', query.locationId);
    if (query?.status) searchParams.set('status', query.status);
    if (query?.page) searchParams.set('page', String(query.page));
    if (query?.pageSize) searchParams.set('pageSize', String(query.pageSize));

    const qs = searchParams.toString();
    return this.request<ListEmployeesResponse>(\`/v1/employees\${qs ? '?' + qs : ''}\`);
  }

  async createEmployee(data: CreateEmployeeRequest): Promise<EmployeeProfile> {
    return this.request<EmployeeProfile>('/v1/employees', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getEmployee(id: string): Promise<EmployeeProfile> {
    return this.request<EmployeeProfile>(\`/v1/employees/\${id}\`);
  }

  async listEmploymentHistory(id: string): Promise<EmploymentPeriod[]> {
    return this.request<EmploymentPeriod[]>(\`/v1/employees/\${id}/employment-history\`);
  }

  async createEmploymentPeriod(id: string, data: CreateEmploymentPeriod): Promise<EmploymentPeriod> {
    return this.request<EmploymentPeriod>(\`/v1/employees/\${id}/employment-history\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateEmployee(id: string, data: UpdateEmployeeRequest): Promise<EmployeeProfile> {
    return this.request<EmployeeProfile>(\`/v1/employees/\${id}\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async terminateEmployee(id: string, data: TerminateEmployeeRequest): Promise<EmployeeProfile> {
    return this.request<EmployeeProfile>(\`/v1/employees/\${id}/terminate\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async resetMemberTwoFactor(id: string): Promise<TwoFactorResetResponse> {
    return this.request<TwoFactorResetResponse>(\`/v1/employees/\${id}/two-factor/reset\`, {
      method: 'POST',
    });
  }

  async revealEmployeeField(id: string, field: 'nationalId' | 'iban'): Promise<RevealFieldResponse> {
    return this.request<RevealFieldResponse>(\`/v1/employees/\${id}/reveal\`, {
      method: 'POST',
      body: JSON.stringify({ field }),
    });
  }

  async listDepartments(): Promise<Department[]> {
    return this.request<Department[]>('/v1/org/departments');
  }

  async createDepartment(data: CreateDepartmentRequest): Promise<Department> {
    return this.request<Department>('/v1/org/departments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateDepartmentCoverage(id: string, data: DepartmentCoverage): Promise<DepartmentCoverage> {
    return this.request<DepartmentCoverage>('/v1/org/departments/' + encodeURIComponent(id) + '/coverage', { method: 'PUT', body: JSON.stringify(data) });
  }

  async listOrgGroups(query: ListOrgGroupsQuery = {}): Promise<OrgGroup[]> {
    const params = new URLSearchParams();
    if (query.kind) params.set('kind', query.kind);
    if (query.includeArchived) params.set('includeArchived', query.includeArchived);
    const qs = params.toString();
    return this.request<OrgGroup[]>('/v1/org/groups' + (qs ? '?' + qs : ''));
  }

  async createOrgGroup(data: CreateOrgGroupRequest): Promise<OrgGroup> {
    return this.request<OrgGroup>('/v1/org/groups', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateOrgGroup(id: string, data: UpdateOrgGroupRequest): Promise<OrgGroup> {
    return this.request<OrgGroup>('/v1/org/groups/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(data) });
  }

  async archiveOrgGroup(id: string): Promise<OrgGroup> {
    return this.request<OrgGroup>('/v1/org/groups/' + encodeURIComponent(id) + '/archive', { method: 'POST' });
  }

  async listEmployeeMemberships(employeeId: string): Promise<EmployeeMembership[]> {
    return this.request<EmployeeMembership[]>('/v1/employees/' + encodeURIComponent(employeeId) + '/memberships');
  }

  async createEmployeeMembership(employeeId: string, data: CreateEmployeeMembershipRequest): Promise<EmployeeMembershipWriteResponse> {
    return this.request<EmployeeMembershipWriteResponse>('/v1/employees/' + encodeURIComponent(employeeId) + '/memberships', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateEmployeeMembership(employeeId: string, membershipId: string, data: UpdateEmployeeMembershipRequest): Promise<EmployeeMembershipWriteResponse> {
    return this.request<EmployeeMembershipWriteResponse>('/v1/employees/' + encodeURIComponent(employeeId) + '/memberships/' + encodeURIComponent(membershipId), { method: 'PATCH', body: JSON.stringify(data) });
  }

  async endEmployeeMembership(employeeId: string, membershipId: string, data: EndEmployeeMembershipRequest): Promise<EmployeeMembership> {
    return this.request<EmployeeMembership>('/v1/employees/' + encodeURIComponent(employeeId) + '/memberships/' + encodeURIComponent(membershipId) + '/end', { method: 'POST', body: JSON.stringify(data) });
  }

  async listLegalEntities(): Promise<LegalEntityOption[]> {
    return this.request<LegalEntityOption[]>('/v1/org/legal-entities');
  }

  async createLegalEntity(data: CreateLegalEntityRequest): Promise<LegalEntityOption> {
    return this.request<LegalEntityOption>('/v1/org/legal-entities', { method: 'POST', body: JSON.stringify(data) });
  }

  async listLocations(): Promise<Location[]> {
    return this.request<Location[]>('/v1/org/locations');
  }

  async createLocation(data: CreateLocationRequest): Promise<Location> {
    return this.request<Location>('/v1/org/locations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateLocation(id: string, data: UpdateLocationRequest): Promise<Location> {
    return this.request<Location>('/v1/org/locations/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(data) });
  }

  // ORG-001: the operator's setup token travels in a header, not the body.
  async runSetupWizard(data: SetupWizardRequest, setupToken: string): Promise<{ success: boolean; organizationId: string }> {
    return this.request<{ success: boolean; organizationId: string }>('/v1/org/setup-wizard', {
      method: 'POST',
      headers: { 'X-Setup-Token': setupToken },
      body: JSON.stringify(data),
    });
  }

  async createInvitation(data: CreateInvitationRequest): Promise<InvitationResponse> {
    return this.request<InvitationResponse>('/v1/invitations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async resendInvitation(id: string): Promise<ResendInvitationResponse> {
    return this.request<ResendInvitationResponse>(\`/v1/invitations/\${id}/resend\`, {
      method: 'POST',
    });
  }

  async getInvitation(token: string): Promise<InvitationDetails> {
    return this.request<InvitationDetails>(\`/v1/invitations/\${token}\`);
  }

  async acceptInvitation(data: AcceptInvitationRequest): Promise<AcceptInvitationResponse> {
    return this.request<AcceptInvitationResponse>('/v1/invitations/accept', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Inspector / auditor access (TIM-008)
  async listAuditors(): Promise<AuditorListResponse> {
    return this.request<AuditorListResponse>('/v1/auditors');
  }

  async updateAuditorAccess(userId: string, data: UpdateAuditorAccessRequest): Promise<Auditor> {
    return this.request<Auditor>(\`/v1/auditors/\${userId}/access\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async cancelAuditorInvitation(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/auditors/invitations/\${id}\`, {
      method: 'DELETE',
    });
  }

  async listKiosks(): Promise<AuditorListResponse> {
    return this.request<AuditorListResponse>('/v1/kiosks');
  }

  async updateKioskAccess(userId: string, data: UpdateAuditorAccessRequest): Promise<Auditor> {
    return this.request<Auditor>(\`/v1/kiosks/\${userId}/access\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async cancelKioskInvitation(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/kiosks/invitations/\${id}\`, {
      method: 'DELETE',
    });
  }

  // Time off & Leave (M2)
  async listLeaveTypes(): Promise<LeaveType[]> {
    return this.request<LeaveType[]>('/v1/leave/types');
  }

  async createLeaveType(data: CreateLeaveTypeRequest): Promise<LeaveType> {
    return this.request<LeaveType>('/v1/leave/types', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getLeaveBalance(employeeId?: string): Promise<LeaveBalanceSummary> {
    const qs = employeeId ? \`?employeeId=\${employeeId}\` : '';
    return this.request<LeaveBalanceSummary>(\`/v1/leave/balance\${qs}\`);
  }

  async listLeaveRequests(params?: { employeeId?: string; mine?: boolean; status?: string; year?: number; page?: number; pageSize?: number }): Promise<LeaveRequest[]> {
    const searchParams = new URLSearchParams();
    if (params?.employeeId) searchParams.set('employeeId', params.employeeId);
    if (params?.mine) searchParams.set('mine', 'true');
    if (params?.status) searchParams.set('status', params.status);
    if (params?.year) searchParams.set('year', String(params.year));
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
    const qs = searchParams.toString();
    return this.request<LeaveRequest[]>(\`/v1/leave/requests\${qs ? '?' + qs : ''}\`);
  }

  async createLeaveRequest(data: CreateLeaveRequest): Promise<LeaveRequest> {
    return this.request<LeaveRequest>('/v1/leave/requests', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async decideLeaveRequest(id: string, data: DecideLeaveRequest): Promise<LeaveRequest> {
    return this.request<LeaveRequest>(\`/v1/leave/requests/\${id}/decide\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async cancelLeaveRequest(id: string): Promise<LeaveRequest> {
    return this.request<LeaveRequest>(\`/v1/leave/requests/\${id}/cancel\`, {
      method: 'POST',
    });
  }

  async adjustLeaveBalance(data: AdjustBalanceRequest): Promise<LeaveLedgerEntry> {
    return this.request<LeaveLedgerEntry>('/v1/leave/adjust', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listLeavePolicies(): Promise<LeavePolicy[]> {
    return this.request<LeavePolicy[]>('/v1/leave/policies');
  }

  async createLeavePolicy(data: CreateLeavePolicyRequest): Promise<LeavePolicy> {
    return this.request<LeavePolicy>('/v1/leave/policies', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateLeavePolicy(id: string, data: UpdateLeavePolicyRequest): Promise<LeavePolicy> {
    return this.request<LeavePolicy>(\`/v1/leave/policies/\${id}\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async listHolidays(params: { locationId: string; year: number }): Promise<Holiday[]> {
    return this.request<Holiday[]>(\`/v1/calendar/holidays?locationId=\${params.locationId}&year=\${params.year}\`);
  }

  async createHoliday(data: CreateHolidayRequest): Promise<Holiday> {
    return this.request<Holiday>('/v1/calendar/holidays', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteHoliday(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/calendar/holidays/\${id}\`, {
      method: 'DELETE',
    });
  }

  async seedStatutoryHolidays(data: SeedStatutoryHolidaysRequest): Promise<Holiday[]> {
    return this.request<Holiday[]>('/v1/calendar/seed-statutory', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Shifts & Rotational Working Systems (TIM-004, TIM-005)
  async listShiftTemplates(): Promise<ShiftTemplate[]> {
    return this.request<ShiftTemplate[]>('/v1/shifts/templates');
  }

  async createShiftTemplate(data: CreateShiftTemplateRequest): Promise<ShiftTemplate> {
    return this.request<ShiftTemplate>('/v1/shifts/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listShiftPatterns(): Promise<ShiftPattern[]> {
    return this.request<ShiftPattern[]>('/v1/shifts/patterns');
  }

  async createShiftPattern(data: CreateShiftPatternRequest): Promise<ShiftPattern> {
    return this.request<ShiftPattern>('/v1/shifts/patterns', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listShiftAssignments(params?: { startDate?: string; endDate?: string; employeeId?: string }): Promise<ShiftAssignment[]> {
    const sp = new URLSearchParams();
    if (params?.startDate) sp.set('startDate', params.startDate);
    if (params?.endDate) sp.set('endDate', params.endDate);
    if (params?.employeeId) sp.set('employeeId', params.employeeId);
    const qs = sp.toString();
    return this.request<ShiftAssignment[]>(\`/v1/shifts/assignments\${qs ? '?' + qs : ''}\`);
  }

  async assignShifts(data: AssignShiftsRequest): Promise<AssignShiftsResponse> {
    return this.request<AssignShiftsResponse>('/v1/shifts/assignments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async generateShiftRoster(data: GenerateRosterRequest): Promise<GenerateRosterResponse> {
    return this.request<GenerateRosterResponse>('/v1/shifts/generate-roster', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listShiftSwaps(params?: { status?: string }): Promise<ShiftSwap[]> {
    const qs = params?.status ? \`?status=\${params.status}\` : '';
    return this.request<ShiftSwap[]>(\`/v1/shifts/swaps\${qs}\`);
  }

  async createShiftSwap(data: CreateShiftSwapRequest): Promise<ShiftSwap> {
    return this.request<ShiftSwap>('/v1/shifts/swaps', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async decideShiftSwap(id: string, data: DecideShiftSwapRequest): Promise<DecideShiftSwapResponse> {
    return this.request<DecideShiftSwapResponse>(\`/v1/shifts/swaps/\${id}\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async listTeamAbsences(params: { startDate: string; endDate: string; departmentId?: string; groupId?: string }): Promise<TeamAbsence[]> {
    const searchParams = new URLSearchParams({
      startDate: params.startDate,
      endDate: params.endDate,
    });
    if (params.departmentId) searchParams.set('departmentId', params.departmentId);
    if (params.groupId) searchParams.set('groupId', params.groupId);
    return this.request<TeamAbsence[]>(\`/v1/calendar/team-absences?\${searchParams.toString()}\`);
  }

  // Calendar subscription URLs (LEA-009)
  async getCalendarSubscription(): Promise<CalendarSubscription> {
    return this.request<CalendarSubscription>('/v1/calendar/subscription');
  }

  async createCalendarSubscription(): Promise<CreatedCalendarSubscription> {
    return this.request<CreatedCalendarSubscription>('/v1/calendar/subscription', {
      method: 'POST',
    });
  }

  async revokeCalendarSubscription(): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/calendar/subscription', {
      method: 'DELETE',
    });
  }

  // Blackout Periods & Coverage (LEA-007)
  async listBlackoutPeriods(params?: { departmentId?: string }): Promise<BlackoutPeriod[]> {
    const qs = params?.departmentId ? \`?departmentId=\${params.departmentId}\` : '';
    return this.request<BlackoutPeriod[]>(\`/v1/leave/blackouts\${qs}\`);
  }

  async createBlackoutPeriod(data: CreateBlackoutPeriod): Promise<BlackoutPeriod> {
    return this.request<BlackoutPeriod>('/v1/leave/blackouts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteBlackoutPeriod(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/leave/blackouts/\${id}\`, {
      method: 'DELETE',
    });
  }

  // Approval Delegations (LEA-008)
  async listApprovalDelegations(params?: { employeeId?: string }): Promise<ApprovalDelegation[]> {
    const qs = params?.employeeId ? \`?employeeId=\${params.employeeId}\` : '';
    return this.request<ApprovalDelegation[]>(\`/v1/leave/delegations\${qs}\`);
  }

  async createApprovalDelegation(data: CreateApprovalDelegation): Promise<ApprovalDelegation> {
    return this.request<ApprovalDelegation>('/v1/leave/delegations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listNotifications(): Promise<NotificationListResponse> {
    return this.request<NotificationListResponse>('/v1/notifications');
  }

  async markNotificationRead(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/notifications/\${id}/read\`, {
      method: 'PATCH',
    });
  }

  async markAllNotificationsRead(): Promise<{ success: boolean; count: number }> {
    return this.request<{ success: boolean; count: number }>('/v1/notifications/read-all', {
      method: 'POST',
    });
  }

  // Document Acknowledgement (DOC-006)
  async acknowledgeDocument(id: string): Promise<{ success: boolean; acknowledgedAt: string }> {
    return this.request<{ success: boolean; acknowledgedAt: string }>(\`/v1/documents/\${id}/acknowledge\`, {
      method: 'POST',
    });
  }

  async getDocumentAcknowledgements(id: string): Promise<{ id: string; employeeId: string; employeeName: string; acknowledgedAt: string }[]> {
    return this.request<{ id: string; employeeId: string; employeeName: string; acknowledgedAt: string }[]>(\`/v1/documents/\${id}/acknowledgements\`);
  }

  // Time tracking (M3)
  async getClockStatus(): Promise<ClockStatusResponse> {
    return this.request<ClockStatusResponse>('/v1/time/current-status');
  }

  async createScheduleAssignment(data: CreateScheduleAssignment): Promise<CreateScheduleAssignmentResponse> {
    return this.request<CreateScheduleAssignmentResponse>('/v1/schedules/assignments', { method: 'POST', body: JSON.stringify(data) });
  }

  async clock(data: ClockRequest): Promise<TimeEvent> {
    return this.request<TimeEvent>('/v1/time/clock', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getTimesheet(params: { startDate: string; endDate: string; employeeId?: string }): Promise<PeriodTimesheetResponse> {
    const searchParams = new URLSearchParams({
      startDate: params.startDate,
      endDate: params.endDate,
    });
    if (params.employeeId) searchParams.set('employeeId', params.employeeId);
    return this.request<PeriodTimesheetResponse>(\`/v1/time/timesheet?\${searchParams.toString()}\`);
  }

  async getOfficialExport(params: { startDate: string; endDate: string; employeeId?: string; scope?: 'employee' | 'organization'; locale?: 'ca' | 'es' | 'en' }): Promise<OfficialExportResponse> {
    const searchParams = new URLSearchParams({
      startDate: params.startDate,
      endDate: params.endDate,
      format: 'json',
    });
    if (params.employeeId) searchParams.set('employeeId', params.employeeId);
    if (params.scope) searchParams.set('scope', params.scope);
    if (params.locale) searchParams.set('locale', params.locale);
    return this.request<OfficialExportResponse>(\`/v1/time/export?\${searchParams.toString()}\`);
  }

  async listExportEmployees(params: { startDate: string; endDate: string }): Promise<ExportEmployeesResponse> {
    const searchParams = new URLSearchParams({
      startDate: params.startDate,
      endDate: params.endDate,
    });
    return this.request<ExportEmployeesResponse>(\`/v1/time/export/employees?\${searchParams.toString()}\`);
  }

  async createTimeExportJob(data: TimeExportJobRequest): Promise<TimeExportJob> {
    return this.request<TimeExportJob>('/v1/time/exports', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listTimeExportJobs(): Promise<TimeExportJobListResponse> {
    return this.request<TimeExportJobListResponse>('/v1/time/exports');
  }

  async getTimeExportJob(id: string): Promise<TimeExportJob> {
    return this.request<TimeExportJob>(\`/v1/time/exports/\${encodeURIComponent(id)}\`);
  }

  async listTimesheetClosures(params: { month: string }): Promise<TimesheetClosuresResponse> {
    const searchParams = new URLSearchParams({ month: params.month });
    return this.request<TimesheetClosuresResponse>(\`/v1/time/closures?\${searchParams.toString()}\`);
  }

  async closeTimesheetPeriod(data: CloseTimesheetPeriodRequest): Promise<CloseTimesheetPeriodResponse> {
    return this.request<CloseTimesheetPeriodResponse>('/v1/time/closures', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async reopenTimesheetPeriod(data: ReopenTimesheetPeriodRequest): Promise<TimesheetClosureItem> {
    return this.request<TimesheetClosureItem>('/v1/time/closures/reopen', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getDayTimeEvents(date: string): Promise<DayTimeEventsResponse> {
    return this.request<DayTimeEventsResponse>(\`/v1/time/events?date=\${encodeURIComponent(date)}\`);
  }

  async listTimeCorrections(params?: { employeeId?: string; status?: string; page?: number; pageSize?: number }): Promise<TimeCorrectionItem[]> {
    const searchParams = new URLSearchParams();
    if (params?.employeeId) searchParams.set('employeeId', params.employeeId);
    if (params?.status) searchParams.set('status', params.status);
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
    const qs = searchParams.toString();
    return this.request<TimeCorrectionItem[]>(\`/v1/time/corrections\${qs ? '?' + qs : ''}\`);
  }

  async createTimeCorrection(data: CreateTimeCorrection): Promise<TimeCorrectionItem> {
    return this.request<TimeCorrectionItem>('/v1/time/corrections', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async decideTimeCorrection(id: string, data: DecideTimeCorrection): Promise<TimeCorrectionItem> {
    return this.request<TimeCorrectionItem>(\`/v1/time/corrections/\${id}/decide\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listPendingApprovals(): Promise<PendingApprovals> {
    return this.request<PendingApprovals>('/v1/approvals/pending');
  }

  // Tablet Kiosk Mode (TIM-010)
  async kioskClock(data: KioskClockRequest): Promise<KioskClockResponse> {
    return this.request<KioskClockResponse>('/v1/time/kiosk/clock', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Employee Kiosk PIN (TIM-010)
  async setEmployeePin(employeeId: string, data: SetEmployeePin): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/people/\${employeeId}/pin\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  // Employee kiosk badge, HR/admin only (TIM-010)
  async setEmployeeBadge(employeeId: string, data: SetEmployeeBadge): Promise<EmployeeBadgeResponse> {
    return this.request<EmployeeBadgeResponse>(\`/v1/people/\${employeeId}/badge\`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async clearEmployeeBadge(employeeId: string): Promise<EmployeeBadgeResponse> {
    return this.request<EmployeeBadgeResponse>(\`/v1/people/\${employeeId}/badge\`, {
      method: 'DELETE',
    });
  }

  // Time Bank & Compensatory Rest (TIM-012)
  async getTimeBank(params?: { employeeId?: string }): Promise<TimeBankSummary> {
    const qs = params?.employeeId ? \`?employeeId=\${params.employeeId}\` : '';
    return this.request<TimeBankSummary>(\`/v1/time/time-bank\${qs}\`);
  }

  async createTimeBankEntry(data: CreateTimeBankEntry): Promise<TimeBankRecord> {
    return this.request<TimeBankRecord>('/v1/time/time-bank/entries', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Documents (M4)
  async listDocuments(params?: { employeeId?: string; category?: string; isCompanyWide?: boolean; page?: number; pageSize?: number }): Promise<DocumentItem[]> {
    const searchParams = new URLSearchParams();
    if (params?.employeeId) searchParams.set('employeeId', params.employeeId);
    if (params?.category) searchParams.set('category', params.category);
    if (params?.isCompanyWide !== undefined) searchParams.set('isCompanyWide', String(params.isCompanyWide));
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
    const qs = searchParams.toString();
    return this.request<DocumentItem[]>(\`/v1/documents\${qs ? '?' + qs : ''}\`);
  }

  async uploadDocument(data: CreateDocumentRequest): Promise<DocumentItem> {
    return this.request<DocumentItem>('/v1/documents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Retries with the same key return the document it created (see the route).
  async uploadDocumentWithKey(data: CreateDocumentRequest, idempotencyKey: string): Promise<DocumentItem> {
    return this.request<DocumentItem>('/v1/documents', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(data),
    });
  }

  async downloadDocument(id: string): Promise<DocumentDownload> {
    return this.request(\`/v1/documents/\${id}/download\`);
  }

  async replaceDocument(id: string, data: ReplaceDocumentRequest): Promise<DocumentItem> {
    return this.request<DocumentItem>(\`/v1/documents/\${id}/versions\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listDocumentVersions(id: string): Promise<DocumentVersionItem[]> {
    return this.request<DocumentVersionItem[]>(\`/v1/documents/\${id}/versions\`);
  }

  async downloadDocumentVersion(id: string, versionNumber: number): Promise<DocumentDownload & { versionNumber: number }> {
    return this.request(\`/v1/documents/\${id}/versions/\${versionNumber}/download\`);
  }

  async deleteDocument(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/documents/\${id}\`, {
      method: 'DELETE',
    });
  }

  async uploadBulkPayslips(data: BulkPayslipUploadRequest): Promise<BulkPayslipReport> {
    return this.request<BulkPayslipReport>('/v1/documents/payslips/bulk', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Checklists & Lifecycle (M4)
  async listChecklistTemplates(type?: string): Promise<ChecklistTemplate[]> {
    const searchParams = new URLSearchParams();
    if (type) searchParams.set('type', type);
    const qs = searchParams.toString();
    return this.request<ChecklistTemplate[]>(\`/v1/checklists/templates\${qs ? '?' + qs : ''}\`);
  }

  async createChecklistTemplate(data: CreateChecklistTemplate): Promise<ChecklistTemplate> {
    return this.request<ChecklistTemplate>('/v1/checklists/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listChecklistInstances(params?: { employeeId?: string; status?: string }): Promise<ChecklistInstance[]> {
    const searchParams = new URLSearchParams();
    if (params?.employeeId) searchParams.set('employeeId', params.employeeId);
    if (params?.status) searchParams.set('status', params.status);
    const qs = searchParams.toString();
    return this.request<ChecklistInstance[]>(\`/v1/checklists/instances\${qs ? '?' + qs : ''}\`);
  }

  async instantiateChecklist(data: InstantiateChecklist): Promise<ChecklistInstance> {
    return this.request<ChecklistInstance>('/v1/checklists/instances', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async toggleChecklistTask(taskId: string, isCompleted: boolean): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>(\`/v1/checklists/tasks/\${taskId}\`, {
      method: 'PATCH',
      body: JSON.stringify({ isCompleted }),
    });
  }

  // Employee Bulk Import (M4)
  async importEmployeesCsv(csvContent: string, dryRun: boolean = false): Promise<EmployeeImportValidationResponse> {
    return this.request<EmployeeImportValidationResponse>('/v1/employees/import', {
      method: 'POST',
      body: JSON.stringify({ csvContent, dryRun }),
    });
  }

  // GDPR DSR Export (M4)
  async getDataSubjectExport(employeeId: string): Promise<DataSubjectExportResponse> {
    return this.request<DataSubjectExportResponse>(\`/v1/employees/\${employeeId}/dsr-export\`);
  }

  // Reports & Insights (M5)
  // ORG-007: an optional breakdown by department or group (teams, projects, areas).
  async getHeadcountReport(startDate: string, endDate: string, breakdown?: { groupBy: 'department' | 'group'; basis?: 'primary' | 'membership' }): Promise<HeadcountReportResponse> {
    const params = new URLSearchParams({ startDate, endDate, ...breakdown });
    return this.request<HeadcountReportResponse>(\`/v1/reports/headcount?\${params}\`);
  }

  async exportHeadcountCsv(startDate: string, endDate: string, breakdown?: { groupBy: 'department' | 'group'; basis?: 'primary' | 'membership' }): Promise<string> {
    const params = new URLSearchParams({ startDate, endDate, ...breakdown });
    return this.request<string>(\`/v1/reports/headcount/export?\${params}\`, undefined, true);
  }

  async getReportsSummary(startDate: string, endDate: string): Promise<ReportsSummaryResponse> {
    const params = new URLSearchParams({ startDate, endDate });
    return this.request<ReportsSummaryResponse>(\`/v1/reports/summary?\${params}\`);
  }

  // RPT-002: CSV text; \`columns\` is the column mapping (key or key:Label, comma-separated).
  async exportGestoriaCsv(periodYearMonth: string, columns?: string): Promise<string> {
    const params = new URLSearchParams({ periodYearMonth, format: 'csv', ...(columns ? { columns } : {}) });
    return this.request<string>(\`/v1/reports/gestoria/export?\${params}\`, undefined, true);
  }

  async exportGestoriaXlsx(periodYearMonth: string, columns?: string): Promise<Blob> {
    const params = new URLSearchParams({ periodYearMonth, format: 'xlsx', ...(columns ? { columns } : {}) });
    return this.request<Blob>(\`/v1/reports/gestoria/export?\${params}\`, undefined, 'blob');
  }

  // Personal Access Tokens (M5)
  async listTokens(): Promise<PersonalAccessTokenItem[]> {
    return this.request<PersonalAccessTokenItem[]>('/v1/tokens');
  }

  async createToken(data: CreatePersonalAccessToken): Promise<TokenCreatedResponse> {
    return this.request<TokenCreatedResponse>('/v1/tokens', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async revokeToken(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/tokens/\${id}\`, {
      method: 'DELETE',
    });
  }

  // Sessions (AUTH-002)
  async listSessions(): Promise<ListSessionsResponse> {
    return this.request<ListSessionsResponse>('/v1/auth/sessions');
  }

  async revokeOtherSessions(): Promise<RevokeOtherSessionsResponse> {
    return this.request<RevokeOtherSessionsResponse>('/v1/auth/sessions', {
      method: 'DELETE',
    });
  }

  async revokeSession(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/auth/sessions/\${id}\`, {
      method: 'DELETE',
    });
  }

  // Org Chart (ORG-004)
  async getOrgChart(): Promise<OrgChartResponse> {
    return this.request<OrgChartResponse>('/v1/people/org-chart');
  }

  // Custom Fields (ORG-005)
  async listCustomFields(): Promise<CustomFieldDefinition[]> {
    return this.request<CustomFieldDefinition[]>('/v1/custom-fields');
  }

  async createCustomField(data: CreateCustomFieldDefinition): Promise<CustomFieldDefinition> {
    return this.request<CustomFieldDefinition>('/v1/custom-fields', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteCustomField(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/custom-fields/\${id}\`, {
      method: 'DELETE',
    });
  }

  async getEmployeeCustomFields(employeeId: string): Promise<CustomFieldValue[]> {
    return this.request<CustomFieldValue[]>(\`/v1/people/\${employeeId}/custom-fields\`);
  }

  async setEmployeeCustomField(employeeId: string, data: SetCustomFieldValue): Promise<CustomFieldValue> {
    return this.request<CustomFieldValue>(\`/v1/people/\${employeeId}/custom-fields\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Emergency Contacts (EMP-002)
  async listEmergencyContacts(employeeId: string): Promise<EmergencyContact[]> {
    return this.request<EmergencyContact[]>(\`/v1/people/\${employeeId}/emergency-contacts\`);
  }

  async createEmergencyContact(employeeId: string, data: CreateEmergencyContact): Promise<EmergencyContact> {
    return this.request<EmergencyContact>(\`/v1/people/\${employeeId}/emergency-contacts\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteEmergencyContact(employeeId: string, contactId: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/people/\${employeeId}/emergency-contacts/\${contactId}\`, {
      method: 'DELETE',
    });
  }

  // Employee Self-Service (EMP-005)
  async selfServiceUpdate(employeeId: string, data: SelfServiceUpdate): Promise<EmployeeProfile> {
    return this.request<EmployeeProfile>(\`/v1/people/\${employeeId}/self-service\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  // 2FA TOTP (AUTH-003)
  async setupTwoFactor(): Promise<TwoFactorSetupResponse> {
    return this.request<TwoFactorSetupResponse>('/v1/auth/2fa/setup', {
      method: 'POST',
    });
  }

  async enableTwoFactor(data: TwoFactorEnableRequest): Promise<TwoFactorEnableResponse> {
    return this.request<TwoFactorEnableResponse>('/v1/auth/2fa/enable', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async verifyTwoFactor(data: TwoFactorVerifyRequest): Promise<SessionResponse> {
    return this.request<SessionResponse>('/v1/auth/2fa/verify', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async disableTwoFactor(data: { code: string }): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>('/v1/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async getRetentionSettings(): Promise<RetentionSettings> {
    return this.request('/v1/settings/retention');
  }

  async updateRetentionSettings(data: RetentionSettingsPatch): Promise<RetentionSettings> {
    return this.request('/v1/settings/retention', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async getWorkingTimePolicySettings(): Promise<WorkingTimePolicySettings> {
    return this.request('/v1/settings/working-time');
  }

  async updateWorkingTimePolicySettings(data: WorkingTimePolicyPatch): Promise<WorkingTimePolicySettings> {
    return this.request('/v1/settings/working-time', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async getSecuritySettings(): Promise<OrgSecuritySettings> {
    return this.request<OrgSecuritySettings>('/v1/settings/security');
  }

  async updateSecuritySettings(data: UpdateOrgSecuritySettings): Promise<OrgSecuritySettings> {
    return this.request<OrgSecuritySettings>('/v1/settings/security', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  // SSO OIDC (AUTH-004)
  async getSsoConfig(): Promise<SsoConfig | null> {
    return this.request<SsoConfig | null>('/v1/sso/config');
  }

  async saveSsoConfig(data: SaveSsoConfigRequest): Promise<SsoConfig> {
    return this.request<SsoConfig>('/v1/sso/config', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  /** Switches a stored configuration off; works without a licence (LIC-003). */
  async disableSsoConfig(): Promise<SsoConfig> {
    return this.request<SsoConfig>('/v1/sso/config/disable', {
      method: 'POST',
    });
  }

  async authorizeSso(data: SsoAuthorizeRequest): Promise<SsoAuthorizeResponse> {
    return this.request<SsoAuthorizeResponse>('/v1/sso/authorize', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  // Document Templates (DOC-007)
  async listDocumentTemplates(category?: string): Promise<DocumentTemplate[]> {
    const qs = category ? \`?category=\${encodeURIComponent(category)}\` : '';
    return this.request<DocumentTemplate[]>(\`/v1/documents/templates\${qs}\`);
  }

  async createDocumentTemplate(data: CreateDocumentTemplate): Promise<DocumentTemplate> {
    return this.request<DocumentTemplate>('/v1/documents/templates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async renderDocumentTemplate(
    templateId: string,
    data: RenderDocumentTemplateRequest,
  ): Promise<RenderDocumentTemplateResponse> {
    return this.request<RenderDocumentTemplateResponse>(\`/v1/documents/templates/\${templateId}/render\`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async deleteDocumentTemplate(templateId: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/documents/templates/\${templateId}\`, {
      method: 'DELETE',
    });
  }

  // ADM-002: audit log for admins and auditors; the export is the same filter as CSV.
  async listAuditLog(filters: { resourceType?: string; resourceId?: string; actorId?: string; from?: string; to?: string; limit?: number; cursor?: string } = {}): Promise<AuditLogListResponse> {
    const params = new URLSearchParams(Object.entries(filters).map(([k, v]) => [k, String(v)]));
    return this.request<AuditLogListResponse>(\`/v1/audit?\${params}\`);
  }

  async getAuditChainStatus(): Promise<AuditChainStatusResponse> {
    return this.request<AuditChainStatusResponse>('/v1/audit/chain-status');
  }

  async exportAuditLogCsv(filters: { resourceType?: string; resourceId?: string; actorId?: string; from?: string; to?: string } = {}): Promise<string> {
    const params = new URLSearchParams(Object.entries(filters).map(([k, v]) => [k, String(v)]));
    return this.request<string>(\`/v1/audit/export?\${params}\`, undefined, true);
  }

  // Webhooks (ADM-006)
  async listWebhooks(): Promise<WebhookItem[]> {
    return this.request<WebhookItem[]>('/v1/webhooks');
  }

  async createWebhook(data: CreateWebhookRequest): Promise<WebhookItem> {
    return this.request<WebhookItem>('/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateWebhook(id: string, data: UpdateWebhookRequest): Promise<WebhookItem> {
    return this.request<WebhookItem>(\`/v1/webhooks/\${id}\`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  async deleteWebhook(id: string): Promise<{ success: boolean }> {
    return this.request<{ success: boolean }>(\`/v1/webhooks/\${id}\`, {
      method: 'DELETE',
    });
  }

  async testWebhook(id: string): Promise<TestWebhookResponse> {
    return this.request<TestWebhookResponse>(\`/v1/webhooks/\${id}/test\`, {
      method: 'POST',
    });
  }
}

export const OpenHrApiClient = LibreHrApiClient;
`;

fs.writeFileSync(path.join(generatedDir, "client.ts"), clientTs, "utf-8");
process.stdout.write("OpenAPI JSON and typed client generated successfully.\n");
