// What the invitation route modules share (split from invitations.ts so each
// concern registers its routes in its own file).
import type { Sql } from "postgres";
import type {
  AuditorAccessRepository,
  AuditRepository,
  EmployeeRepository,
  IdentityRepository,
  InvitationRepository,
  SsoRepository,
} from "@librehr/db";
import type { MailPort } from "../ports/mail.js";
import type { AuthPort } from "../ports/auth.js";
import type { InvitationRouteOptions } from "./invitations.js";
import type { createInvitationRateLimiters } from "./invitation-rate-limits.js";

export interface InvitationRoutesContext {
  sql: Sql;
  authPort: AuthPort;
  mailPort: MailPort | undefined;
  cookieOptions: InvitationRouteOptions;
  appUrl: string | undefined;
  limit: ReturnType<typeof createInvitationRateLimiters>;
  invitationRepo: InvitationRepository;
  identityRepo: IdentityRepository;
  employeeRepo: EmployeeRepository;
  auditRepo: AuditRepository;
  auditorRepo: AuditorAccessRepository;
  ssoRepo: SsoRepository;
}
