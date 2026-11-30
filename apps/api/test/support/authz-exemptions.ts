/**
 * Routes the route inventory (route-inventory.test.ts) accepts without an
 * authorization matrix suite. Each entry is `"METHOD /v1/route"` as Hono
 * registers it. The list only shrinks: when a route gets a matrix suite,
 * delete it here in the same PR (the inventory fails on a stale entry).
 * See docs/guides/testing-authorization.md.
 */
export interface ExemptionGroup {
  /** Why these routes have no matrix (and where they are tested today). */
  reason: string;
  /**
   * True for routes that answer without a session by design, so the matrix
   * (401, 403 per role, cross-tenant) does not apply. Public routes need no
   * issue; every other group links the issue that tracks its matrix.
   */
  public?: true;
  /** Issue tracking the matrix for these routes. Required unless public. */
  issue?: string;
  /** Registered in one edition only. Omitted: registered in both. */
  edition?: "community" | "business";
  routes: readonly string[];
}

/** Backlog of authenticated routes still to bring under the matrix. */
const BACKLOG = "https://github.com/miquelsolaa/librehr/issues/289";

export const AUTHZ_EXEMPTIONS: readonly ExemptionGroup[] = [
  {
    reason:
      "Sign-in, recovery and second-factor flows: no session exists yet. " +
      "Covered by auth*, password-reset and email-verification suites.",
    public: true,
    routes: [
      "POST /v1/auth/sign-in",
      "POST /v1/auth/sign-out",
      "POST /v1/auth/password-reset",
      "POST /v1/auth/password-reset/confirm",
      "POST /v1/auth/email-verification/confirm",
      "POST /v1/auth/2fa/verify",
    ],
  },
  {
    reason:
      "Invitation lookup and acceptance are addressed by an unguessable " +
      "token, before the invitee has an account (app-role-auth, auditor-access).",
    public: true,
    routes: ["GET /v1/invitations/:token", "POST /v1/invitations/accept"],
  },
  {
    reason:
      "First-run bootstrap: creates the first organization and admin, gated " +
      "by the setup token and rate limited per IP (setup-wizard, " +
      "password-creation, email-verification suites).",
    public: true,
    routes: ["POST /v1/org/setup-wizard"],
  },
  {
    reason: "Public OpenAPI document, no tenant data (health.int.test.ts).",
    public: true,
    routes: ["GET /v1/openapi.json"],
  },
  {
    reason:
      "Business SSO sign-in: the identity provider round trip runs before " +
      "a session exists (sso-callback.int.test.ts).",
    public: true,
    edition: "business",
    routes: ["POST /v1/sso/authorize", "GET /v1/sso/callback"],
  },
  {
    reason:
      "Session-bound account routes with no tenant resource in the path " +
      "(me, edition, 2FA enrolment, email verification resend).",
    issue: BACKLOG,
    routes: [
      "GET /v1/me",
      "GET /v1/edition",
      "POST /v1/auth/2fa/setup",
      "POST /v1/auth/2fa/enable",
      "POST /v1/auth/2fa/disable",
      "POST /v1/auth/email-verification",
    ],
  },
  {
    reason:
      "SSO configuration (sso.int.test.ts, auth-security; both still on " +
      "fake SQL, so not RLS-backed: #296).",
    issue: BACKLOG,
    routes: ["GET /v1/sso/config"],
  },
  {
    reason:
      "Community SSO disable fallback (sso.int.test.ts, still on fake SQL: " +
      "#296).",
    issue: BACKLOG,
    edition: "community",
    routes: ["POST /v1/sso/config/disable"],
  },
  {
    reason:
      "Business SSO configuration (sso.int.test.ts, still on fake SQL: #296).",
    issue: BACKLOG,
    edition: "business",
    routes: ["POST /v1/sso/config"],
  },
  {
    reason:
      "Organization structure: org, groups, locations, legal entities, org " +
      "chart (location-entities, memberships, org-self-service suites; " +
      "org-self-service is still on fake SQL: #296).",
    issue: BACKLOG,
    routes: [
      "GET /v1/org",
      "GET /v1/org/groups",
      "POST /v1/org/groups",
      "PATCH /v1/org/groups/:id",
      "POST /v1/org/groups/:id/archive",
      "GET /v1/org/locations",
      "POST /v1/org/locations",
      "GET /v1/org/legal-entities",
      "POST /v1/org/legal-entities",
      "GET /v1/people/org-chart",
      "GET /v1/employees/org-chart",
    ],
  },
  {
    reason:
      "Employee reads, history, memberships, DSR export and invitations " +
      "(employees-scope, memberships, employment-history, dsr suites).",
    issue: BACKLOG,
    routes: [
      "GET /v1/employees",
      "GET /v1/employees/:id",
      "GET /v1/employees/:id/dsr-export",
      "GET /v1/employees/:id/employment-history",
      "POST /v1/employees/:id/employment-history",
      "GET /v1/employees/:id/memberships",
      "POST /v1/employees/:id/memberships",
      "PATCH /v1/employees/:id/memberships/:membershipId",
      "POST /v1/employees/:id/memberships/:membershipId/end",
      "POST /v1/invitations",
    ],
  },
  {
    reason:
      "People self-service data: custom-field values and emergency contacts " +
      "(self-service-scope, employees-scope, org-self-service suites; " +
      "org-self-service is still on fake SQL: #296).",
    issue: BACKLOG,
    routes: [
      "GET /v1/people/:id/custom-fields",
      "POST /v1/people/:id/custom-fields",
      "GET /v1/people/:id/emergency-contacts",
      "POST /v1/people/:id/emergency-contacts",
      "DELETE /v1/people/:id/emergency-contacts/:contactId",
    ],
  },
  {
    reason:
      "Leave requests, approvals, balances, policies, delegations and team " +
      "calendar (approvals, leave-*, calendar-scope suites).",
    issue: BACKLOG,
    routes: [
      "GET /v1/leave/requests",
      "POST /v1/leave/requests",
      "POST /v1/leave/requests/:id/decide",
      "GET /v1/leave/balance",
      "POST /v1/leave/adjust",
      "GET /v1/leave/policies",
      "POST /v1/leave/policies",
      "PATCH /v1/leave/policies/:id",
      "GET /v1/leave/delegations",
      "DELETE /v1/leave/blackouts/:id",
      "GET /v1/approvals/pending",
      "GET /v1/calendar/team-absences",
      "GET /v1/calendar/feed.ics",
    ],
  },
  {
    reason:
      "Time tracking: clock, timesheet, corrections, closures, time bank, " +
      "exports (time*, approvals, time-export-* suites).",
    issue: BACKLOG,
    routes: [
      "POST /v1/time/clock",
      "GET /v1/time/current-status",
      "GET /v1/time/timesheet",
      "GET /v1/time/corrections",
      "POST /v1/time/corrections",
      "POST /v1/time/corrections/:id/decide",
      "GET /v1/time/closures",
      "POST /v1/time/closures",
      "POST /v1/time/closures/reopen",
      "GET /v1/time/time-bank",
      "GET /v1/time/export",
      "GET /v1/time/export/employees",
      "GET /v1/time/exports",
      "POST /v1/time/exports",
      "GET /v1/time/exports/:id",
      "GET /v1/time/exports/:id/download",
    ],
  },
  {
    reason: "Shift assignments and swaps (shifts-scope, shifts suites).",
    issue: BACKLOG,
    routes: [
      "GET /v1/shifts/assignments",
      "POST /v1/shifts/assignments",
      "GET /v1/shifts/swaps",
      "PATCH /v1/shifts/swaps/:id",
    ],
  },
  {
    reason:
      "Document reads, acknowledgement, deletion and template rendering " +
      "(documents-scope, documents-lifecycle suites; documents-lifecycle " +
      "is still on fake SQL: #296).",
    issue: BACKLOG,
    routes: [
      "GET /v1/documents",
      "DELETE /v1/documents/:id",
      "GET /v1/documents/:id/download",
      "POST /v1/documents/:id/acknowledge",
      "GET /v1/documents/:id/acknowledgements",
      "DELETE /v1/documents/templates/:id",
      "POST /v1/documents/templates/:id/render",
    ],
  },
  {
    reason: "Onboarding checklists (checklists-scope, self-service-scope).",
    issue: BACKLOG,
    routes: [
      "GET /v1/checklists/instances",
      "POST /v1/checklists/instances",
      "PATCH /v1/checklists/tasks/:id",
    ],
  },
  {
    reason: "Notifications of the signed-in user (self-service-scope).",
    issue: BACKLOG,
    routes: [
      "GET /v1/notifications",
      "PATCH /v1/notifications/:id/read",
      "POST /v1/notifications/read-all",
    ],
  },
  {
    reason:
      "Admin integrations, settings, audit and auditor access (pat-scopes, " +
      "webhooks, settings-security, audit, auditor-access suites).",
    issue: BACKLOG,
    routes: [
      "GET /v1/tokens",
      "POST /v1/tokens",
      "GET /v1/webhooks",
      "POST /v1/webhooks",
      "POST /v1/webhooks/:id/test",
      "GET /v1/settings/security",
      "PATCH /v1/settings/security",
      "GET /v1/audit",
      "GET /v1/auditors",
      "PATCH /v1/auditors/:userId/access",
      "DELETE /v1/auditors/invitations/:id",
    ],
  },
  {
    reason: "Headcount report and export (reports-headcount.int.test.ts).",
    issue: BACKLOG,
    routes: ["GET /v1/reports/headcount", "GET /v1/reports/headcount/export"],
  },
];
