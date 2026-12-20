/**
 * Personal access token surface (ADM-006): the allow-list of routes a token
 * may call and the scope each one needs. A route that is not listed here is
 * refused for every token, so a new route is closed to tokens until someone
 * classifies it (test/pat-scope-inventory.test.ts fails until then).
 *
 * - `read`:  reading the integration surface (people directory, leave, time
 *   records, schedules, document metadata, organization structure).
 * - `write`: day-to-day actions an employee or manager performs (request and
 *   decide leave, clock, corrections, shift swaps, own profile).
 * - `admin`: what only administrators do (managing people, organization
 *   structure, policies, documents, webhooks, audit) and every bulk
 *   export of personal data.
 * - `none`:  listed so the inventory knows the route, but never reachable
 *   with a token: credentials, sessions, security and retention settings,
 *   tokens, SSO, auditor access, kiosk devices, file downloads, reports.
 *
 * Scopes only narrow: the owner's role is still checked by the route.
 */
export type PatRouteScope = "read" | "write" | "admin" | "none";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Rows are `[methods, route template as registered, scope]`. */
const TABLE: readonly (readonly [string, string, PatRouteScope])[] = [
  // Identity and instance.
  ["GET", "/v1/me", "read"],
  ["GET", "/v1/edition", "read"],
  ["GET", "/v1/openapi.json", "read"],
  ["GET", "/v1/notifications", "read"],
  ["PATCH", "/v1/notifications/:id/read", "write"],
  ["POST", "/v1/notifications/read-all", "write"],
  ["GET", "/v1/approvals/pending", "read"],

  // People.
  ["GET", "/v1/employees", "read"],
  ["GET", "/v1/employees/org-chart", "read"],
  ["GET", "/v1/people/org-chart", "read"],
  ["GET", "/v1/employees/:id", "read"],
  ["GET", "/v1/employees/:id/employment-history", "read"],
  ["GET", "/v1/employees/:id/memberships", "read"],
  ["GET", "/v1/people/:id/custom-fields", "read"],
  ["GET", "/v1/people/:id/emergency-contacts", "read"],
  ["PATCH", "/v1/people/:id/self-service", "write"],
  ["POST", "/v1/people/:id/emergency-contacts", "write"],
  ["DELETE", "/v1/people/:id/emergency-contacts/:contactId", "write"],
  ["POST", "/v1/employees", "admin"],
  ["PATCH", "/v1/employees/:id", "admin"],
  ["POST", "/v1/employees/:id/terminate", "admin"],
  ["POST", "/v1/employees/:id/employment-history", "admin"],
  ["POST", "/v1/employees/:id/memberships", "admin"],
  ["PATCH", "/v1/employees/:id/memberships/:membershipId", "admin"],
  ["POST", "/v1/employees/:id/memberships/:membershipId/end", "admin"],
  ["POST", "/v1/employees/:id/reveal", "admin"],
  ["POST", "/v1/employees/import", "admin"],
  ["POST", "/v1/people/:id/custom-fields", "admin"],
  ["PUT DELETE", "/v1/people/:id/badge", "admin"],
  // Bulk personal data leaves the system: admin scope only.
  ["GET", "/v1/employees/export", "admin"],
  ["GET", "/v1/employees/:id/dsr-export", "admin"],
  // A kiosk PIN is a credential.
  ["PATCH", "/v1/people/:id/pin", "none"],

  // Organization structure and configuration.
  ["GET", "/v1/org", "read"],
  ["GET", "/v1/org/departments", "read"],
  ["GET", "/v1/org/groups", "read"],
  ["GET", "/v1/org/legal-entities", "read"],
  ["GET", "/v1/org/locations", "read"],
  ["GET", "/v1/custom-fields", "read"],
  ["PATCH", "/v1/org", "admin"],
  ["POST", "/v1/org/departments", "admin"],
  ["PUT", "/v1/org/departments/:id/coverage", "admin"],
  ["POST", "/v1/org/groups", "admin"],
  ["PATCH", "/v1/org/groups/:id", "admin"],
  ["POST", "/v1/org/groups/:id/archive", "admin"],
  ["POST", "/v1/org/legal-entities", "admin"],
  ["POST", "/v1/org/locations", "admin"],
  ["PATCH", "/v1/org/locations/:id", "admin"],
  ["POST", "/v1/custom-fields", "admin"],
  ["DELETE", "/v1/custom-fields/:id", "admin"],
  ["POST", "/v1/org/setup-wizard", "none"],

  // Calendar.
  ["GET", "/v1/calendar/holidays", "read"],
  ["GET", "/v1/calendar/team-absences", "read"],
  ["GET", "/v1/calendar/feed.ics", "read"],
  // LEA-009: secret subscription URLs are managed in the browser only; the
  // feed itself authenticates by its own secret, never by a token.
  ["GET POST DELETE", "/v1/calendar/subscription", "none"],
  ["GET", "/v1/calendar/subscription/:file", "none"],
  ["POST", "/v1/calendar/holidays", "admin"],
  ["DELETE", "/v1/calendar/holidays/:id", "admin"],
  ["POST", "/v1/calendar/seed-statutory", "admin"],

  // Time off.
  ["GET", "/v1/leave/balance", "read"],
  ["GET", "/v1/leave/requests", "read"],
  ["GET", "/v1/leave/types", "read"],
  ["GET", "/v1/leave/policies", "read"],
  ["GET", "/v1/leave/blackouts", "read"],
  ["GET", "/v1/leave/delegations", "read"],
  ["POST", "/v1/leave/requests", "write"],
  ["POST", "/v1/leave/requests/:id/cancel", "write"],
  ["POST", "/v1/leave/requests/:id/decide", "write"],
  ["POST", "/v1/leave/delegations", "write"],
  ["POST", "/v1/leave/types", "admin"],
  ["POST", "/v1/leave/policies", "admin"],
  ["PATCH", "/v1/leave/policies/:id", "admin"],
  ["POST", "/v1/leave/blackouts", "admin"],
  ["DELETE", "/v1/leave/blackouts/:id", "admin"],
  ["POST", "/v1/leave/adjust", "admin"],

  // Time tracking.
  ["GET", "/v1/time/current-status", "read"],
  ["GET", "/v1/time/timesheet", "read"],
  ["GET", "/v1/time/events", "read"],
  ["GET", "/v1/time/corrections", "read"],
  ["GET", "/v1/time/time-bank", "read"],
  ["GET", "/v1/time/closures", "read"],
  ["POST", "/v1/time/clock", "write"],
  ["POST", "/v1/time/corrections", "write"],
  ["POST", "/v1/time/corrections/:id/decide", "write"],
  ["POST", "/v1/time/time-bank/entries", "write"],
  ["POST", "/v1/time/closures", "admin"],
  ["POST", "/v1/time/closures/reopen", "admin"],
  // The official record (TIM-006) is a bulk export of personal data.
  ["GET", "/v1/time/export", "admin"],
  ["GET", "/v1/time/export/employees", "admin"],
  ["GET POST", "/v1/time/exports", "admin"],
  ["GET", "/v1/time/exports/:id", "admin"],
  ["GET", "/v1/time/exports/:id/download", "admin"],
  // A kiosk is operated from a device session, never from a token.
  ["POST", "/v1/time/kiosk/clock", "none"],

  // Schedules and shifts.
  ["GET", "/v1/schedules", "read"],
  ["GET", "/v1/schedules/my-schedule", "read"],
  ["GET", "/v1/shifts/assignments", "read"],
  ["GET", "/v1/shifts/patterns", "read"],
  ["GET", "/v1/shifts/swaps", "read"],
  ["GET", "/v1/shifts/templates", "read"],
  ["POST", "/v1/shifts/swaps", "write"],
  ["PATCH", "/v1/shifts/swaps/:id", "write"],
  ["POST", "/v1/shifts/assignments", "write"],
  ["POST", "/v1/shifts/generate-roster", "write"],
  ["POST", "/v1/shifts/patterns", "admin"],
  ["POST", "/v1/shifts/templates", "admin"],
  ["POST", "/v1/schedules/assignments", "admin"],

  // Documents: metadata only. File contents are downloaded in the app.
  ["GET", "/v1/documents", "read"],
  ["GET", "/v1/documents/:id/versions", "read"],
  ["GET", "/v1/documents/:id/acknowledgements", "read"],
  ["GET", "/v1/documents/templates", "read"],
  ["POST", "/v1/documents/:id/acknowledge", "write"],
  ["POST", "/v1/documents", "admin"],
  ["DELETE", "/v1/documents/:id", "admin"],
  ["POST", "/v1/documents/:id/versions", "admin"],
  ["POST", "/v1/documents/payslips/bulk", "admin"],
  ["POST", "/v1/documents/templates", "admin"],
  ["DELETE", "/v1/documents/templates/:id", "admin"],
  ["POST", "/v1/documents/templates/:id/render", "admin"],
  ["GET", "/v1/documents/:id/download", "none"],
  ["GET", "/v1/documents/:id/versions/:versionNumber/download", "none"],

  // Onboarding and offboarding checklists.
  ["GET", "/v1/checklists/instances", "read"],
  ["GET", "/v1/checklists/templates", "read"],
  ["PATCH", "/v1/checklists/tasks/:id", "write"],
  ["POST", "/v1/checklists/instances", "admin"],
  ["POST", "/v1/checklists/templates", "admin"],

  // Administration.
  ["GET", "/v1/audit", "admin"],
  ["GET", "/v1/audit/chain-status", "admin"],
  ["GET", "/v1/audit/export", "admin"],
  // Reports need an administrator session until report scopes exist.
  ["GET", "/v1/reports/summary", "none"],
  ["GET", "/v1/reports/headcount", "none"],
  ["GET", "/v1/reports/headcount/export", "none"],
  ["GET", "/v1/reports/gestoria/export", "none"],
  ["GET POST", "/v1/webhooks", "admin"],
  ["PATCH DELETE", "/v1/webhooks/:id", "admin"],
  ["POST", "/v1/webhooks/:id/test", "admin"],
  // Auditor and admin invitations also need an interactive session; the
  // route checks that from the body.
  ["POST", "/v1/invitations", "admin"],
  ["POST", "/v1/invitations/:id/resend", "admin"],
  ["GET", "/v1/invitations/:token", "none"],
  ["POST", "/v1/invitations/accept", "none"],
  ["GET PATCH", "/v1/settings/retention", "none"],
  // TIM-005: changing the working-time policy needs an administrator session.
  ["GET PATCH", "/v1/settings/working-time", "none"],
];

/**
 * Route groups that are never reachable with a token, whatever its scopes:
 * tokens authenticate without a second factor, so credentials, sessions and
 * access control stay interactive. Checked before the table.
 */
export const PAT_INTERACTIVE_ONLY: readonly RegExp[] = [
  /^\/v1\/me\/email(\/|$)/,
  /^\/v1\/(auth|tokens|setup|sso)(\/|$)/,
  /^\/v1\/settings\/security(\/|$)/,
  // AUTH-003: resetting a member's second factor is access control too.
  /^\/v1\/employees\/[^/]+\/two-factor(\/|$)/,
  // TIM-008: granting or extending auditor access is access control too.
  /^\/v1\/auditors(\/|$)/,
  /^\/v1\/kiosks(\/|$)/,
  /^\/v1\/org\/setup-wizard$/,
];

interface Entry {
  method: Method;
  template: string;
  scope: PatRouteScope;
  pattern: RegExp;
  params: number;
}

const escape = (literal: string) =>
  literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ENTRIES: readonly Entry[] = TABLE.flatMap(
  ([methods, template, scope]) => {
    const segments = template.split("/");
    const pattern = new RegExp(
      `^${segments.map((s) => (s.startsWith(":") ? "[^/]+" : escape(s))).join("/")}$`,
    );
    const params = segments.filter((s) => s.startsWith(":")).length;
    return methods.split(" ").map((method) => ({
      method: method as Method,
      template,
      scope,
      pattern,
      params,
    }));
  },
);

/** Every classified route as `METHOD /v1/template`, for the inventory test. */
export const PAT_CLASSIFIED_ROUTES: ReadonlyMap<string, PatRouteScope> =
  new Map(ENTRIES.map((e) => [`${e.method} ${e.template}`, e.scope]));

/**
 * The scope a token needs for `method path`, or "none" when the route is
 * interactive-only or not classified (default deny). When a literal route
 * and a parameterized one both match (`/v1/employees/export` and
 * `/v1/employees/:id`), the one with fewer parameters wins, as in the router.
 *
 * @example
 * patRouteScope("GET", "/v1/employees/export"); // "admin"
 * patRouteScope("GET", "/v1/employees/3f0c"); // "read"
 * patRouteScope("GET", "/v1/something/new"); // "none"
 */
export function patRouteScope(method: string, path: string): PatRouteScope {
  if (!path.startsWith("/v1/")) return "none";
  if (PAT_INTERACTIVE_ONLY.some((re) => re.test(path))) return "none";
  const upper = method.toUpperCase();
  const verb = upper === "HEAD" ? "GET" : upper;
  let best: Entry | null = null;
  for (const entry of ENTRIES) {
    if (entry.method !== verb || !entry.pattern.test(path)) continue;
    if (!best || entry.params < best.params) best = entry;
  }
  return best?.scope ?? "none";
}
