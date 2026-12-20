# Personal access tokens (ADM-006)

A personal access token lets a script or an integration call the LibreHR API
as the user who created it, without a browser session. Create and revoke
tokens in **Settings**, on the API tokens page. The token is shown once; LibreHR
stores only a hash.

Send it as a bearer token:

```
Authorization: Bearer <token>
```

## What a token can do

A token never does more than its owner. Every request is checked twice:

1. **The owner's role**, exactly as in the app (an employee's token sees the
   employee's own data, a manager's token their reports, and so on).
2. **The token's scopes**, which only narrow that.

The token surface is an allow-list. A route that is not in the table below is
refused for every token with `403` and code `TOKEN_SCOPE_INSUFFICIENT`, and so
is a new route until it has been added to the list on purpose.

| Scope   | Includes | What it reaches                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `read`  |          | Reading: own profile (`/v1/me`), people directory and org chart, employment history, organization structure (departments, groups, locations, legal entities), holidays and team absences, leave balances, requests, types, policies and blackouts, time status, timesheets, corrections, time bank and closures, schedules and shifts, document metadata (not files), checklists, notifications, pending approvals                                                       |
| `write` | `read`   | Day-to-day actions: request, cancel and decide leave, leave delegations, clock in and out, request and decide time corrections, time bank entries, shift swaps and rostering, own profile and emergency contacts, acknowledge a document, complete a checklist task, mark notifications read                                                                                                                                                                             |
| `admin` | `write`  | Administration: create, edit, import and terminate employees, memberships, sensitive-field reveal, organization structure and custom fields, holidays, leave types, policies, blackouts and adjustments, month closures, shift and schedule templates, uploading and deleting documents and templates, bulk payslips, webhooks, the audit log, invitations of managers and employees, and every bulk export (employee export, data-subject export, official time export) |

The exact list, route by route, is `apps/api/src/middleware/pat-scope-table.ts`.

## What no token can do

Tokens authenticate without a second factor, so the following always need a
signed-in session, whatever the scopes:

- Sign-in, sessions, password, two-factor and login email changes.
- Creating, listing and revoking tokens.
- Organization security settings and retention settings.
- SSO configuration.
- Auditor and kiosk account access, and inviting an auditor, kiosk, or administrator.
- Setting a kiosk PIN and operating a kiosk.
- Downloading document files (tokens see document metadata only).
- Reports, including the gestoría export.

## Lifetime

A token works until it is revoked. Enabling two-factor authentication on the
account revokes all of its tokens. When the owner's access to the organization
ends, their tokens stop working.

While the organization requires two-factor authentication (Settings ->
Security) and the owner has not set it up, the owner's tokens are refused on
every route with `403 TWO_FACTOR_ENROLMENT_REQUIRED`, and no new token can be
created. The owner can still list and revoke their tokens from a signed-in
browser session, so a leaked token can be cut off before enrolling. Nothing is
deleted while the setting is on, but setting up 2FA then
revokes the old tokens as above, so create new ones afterwards.
