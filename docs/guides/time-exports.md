# Working-time exports (TIM-006)

The working-time export is the daily record of working time that the Labour
and Social Security Inspectorate, workers and their representatives may ask
for (Estatuto de los Trabajadores art. 34.9). See `COMPLIANCE.md` §3 for the
legal background.

## Who can export what

| Role     | Own record | Direct reports | Any employee | Whole organization |
| -------- | ---------- | -------------- | ------------ | ------------------ |
| Employee | yes        | no             | no           | no                 |
| Manager  | yes        | yes            | no           | no                 |
| Auditor  | yes        | yes            | yes          | yes                |
| Admin    | yes        | yes            | yes          | yes                |

An employee outside your scope gives `403`; an unknown id gives `404`.

## Inspector access (TIM-008)

Labour inspectors and external auditors use the read-only `auditor` role.
Their access is time-limited:

- An admin invites them from **Settings -> Inspector access**
  (`/settings/auditors`) with an email address and the last day of access.
  Days are read in the organization's time zone: access lasts until the end
  of that day there. The API (`POST /v1/invitations` with `role: "auditor"`)
  requires `accessUntil` (`YYYY-MM-DD`), from today up to the organization's
  maximum access period ahead (default 90 days, configurable there from 1 to
  366). Other days give `400` with code `AUDITOR_ACCESS_END_IN_PAST` or
  `AUDITOR_ACCESS_END_TOO_FAR`. Inviting an auditor (or an admin) needs an
  interactive session: a personal access token, even an admin one, gets
  `403` `TOKEN_SCOPE_INSUFFICIENT` and nothing is created (manager and
  employee invitations still accept admin tokens).
- When the last day ends, the auditor's sessions and API tokens stop
  working and they can no longer sign in. Nothing else is deleted. An
  invitation link whose access period has already ended answers `410`
  `INVITATION_ACCESS_EXPIRED`.
- On the same page an admin can move the last day (within the maximum),
  revoke access at once (which also signs the auditor out), and see and
  cancel pending auditor invitations (`GET /v1/auditors`,
  `PATCH /v1/auditors/{userId}/access` with `{ "accessUntil": "..." }` or
  `{ "revoke": true }`, `DELETE /v1/auditors/invitations/{id}`; admins only,
  and not available to personal access tokens).
- A pending invitation cannot hand back access: revoking or shortening
  access expires the person's pending invitations to the organization, and
  an invitation older than the last access change is refused on acceptance.
- Every change is in the audit log as `membership.access_update` with the
  previous and new end date (no names or emails), and cancelled invitations
  as `invitation.cancel`; the auditor's exports and record views are logged
  as described below.

## Request

`GET /v1/time/export` with these query parameters:

| Parameter    | Values                                | Default                  |
| ------------ | ------------------------------------- | ------------------------ |
| `startDate`  | `YYYY-MM-DD`                          | required                 |
| `endDate`    | `YYYY-MM-DD`, on or after `startDate` | required                 |
| `format`     | `json`, `csv`, `pdf`                  | `json`                   |
| `scope`      | `employee`, `organization`            | `employee`               |
| `employeeId` | employee id (only with `employee`)    | your own employee record |
| `locale`     | `ca`, `es`, `en` (document language)  | `es`                     |

A period covers at most 366 days.

Approved corrections replace the original event in calculated times and totals.
If events share a recording timestamp, the order in the employee's event chain
determines which correction applies.

- **Time zones.** Each employee's days (local midnight to local midnight) and
  clock times are in that employee's time zone: their location's, else the
  organization's. This is the same in both scopes, so an employee's rows are
  identical in their own export and in the organization export. Every row
  names its zone in a "Time zone" column; the header shows the organization's
  zone and the generation time in it. For example, with a Europe/Madrid
  organization, an employee at an Atlantic/Canary location who clocks in at
  08:00 UTC in November reads `08:00`, a Madrid colleague `09:00`.
- **Employment days.** The last column, "Employed" ("Contractat",
  "Contratado"), says whether the day falls inside one of the employee's
  employment periods, taken from their employment records. Terminating an
  employee only records a termination date and leaves the current employment
  record open, so the export ends any record that is open, or ends later, on
  the termination date, provided it started on or before it; a record that
  starts after the termination date is a re-hire and is not cut. An employee
  without employment records is employed every day unless terminated, then
  until the termination date. The organization scope and the employee picker
  use the same rule. A day outside employment expects 0 minutes, so its
  difference equals the work recorded that day, which is still listed with
  its anomaly and corrected flags: a former or not-yet-hired employee never
  shows a fake absence. JSON responses also carry the flag per row in
  `rowsEmployed` (null on a "schedule not configured" row), and the preview
  badges those days with the document's own "Employed" label and value.
  The timesheet endpoint (`GET /v1/time/timesheet`) does not apply
  employment days: it still expects the schedule on every day of the period
  and answers `409 SCHEDULE_NOT_CONFIGURED` when one is missing.
- **Employee scope.** If no schedule covers every day of the period on which
  the employee is employed, the export fails with
  `409 SCHEDULE_NOT_CONFIGURED`. An employee with no employed day in the
  period (for example a manager's former report) is exported with every day
  flagged instead. Without `employeeId`, a user who has no employee record
  gets `404`.
- **Organization scope.** Every employee with an employment record that
  overlaps the period (a re-hired employee is included whatever their old
  termination date says), with no employment record at all and not terminated
  before the period, or with a time record in the period (recorded work is
  always listed, even if HR data says otherwise). Ordered by last name. An
  employee without a configured schedule appears on one row marked "schedule
  not configured" instead of failing the export.
- **Size limit.** An organization export covers at most 50,000 employee-days
  (number of employees listed × days in the period; about 136 employees for a
  full year or 1,600 for a 31-day month). A larger request fails with
  `422 EXPORT_TOO_LARGE`: export shorter periods (for example month by month).
- **Rate limit.** Each user can request 10 exports per minute (per client
  address, behind `TRUST_PROXY` hops). Beyond that the API answers
  `429 RATE_LIMIT_EXCEEDED` with a `Retry-After` header.

## Employee picker

`GET /v1/time/export/employees?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` lists
whom the caller may export for that period, as `{ items: [{ id, name }] }`
sorted by name. The web export page fills its employee picker from it and
reloads it when the dates change.

| Role     | Listed                                                         |
| -------- | -------------------------------------------------------------- |
| Employee | themselves                                                     |
| Manager  | themselves and their direct reports                            |
| Auditor  | every employee an organization export of the period would list |
| Admin    | every employee an organization export of the period would list |

The list starts from the same employees as an organization export of the
period (see above) and keeps those inside the caller's `time.record.read`
scope. It needs `time.record.read` only, not `employee.read`, so an auditor
can pick one employee without seeing the employee directory. It returns ids
and display names only (no email, department or other directory fields).
Period rules are the export's: `400` for an invalid date, an end before the
start or more than 366 days; `401` without a session; `403` without
`time.record.read`.

- **Audit log (TIM-008).** A caller with organization-wide `time.record.read`
  but no `employee.read` (the auditor role) gets one
  `inspector.export_picker_access` entry per call, with the period and the
  number of employees listed (`periodStart`, `periodEnd`, `employeeCount`):
  no names or emails. Admin, manager and employee listings are not logged;
  their exports are (see below).
- **Rate limit.** 60 requests per minute per user and client address, counted
  apart from the export's 10. Beyond that the API answers
  `429 RATE_LIMIT_EXCEEDED` with a `Retry-After` header.
- **Web page.** While the list reloads after a date change, the employee
  select and the export buttons are disabled. If the new period no longer
  lists the selected employee, the choice resets to your own record and the
  page says so. If the list cannot be loaded, it is cleared and only your own
  record can be exported.

## What the document contains

- A header with the organization, period, scope, the organization's time
  zone, generation time (UTC and local), who generated it (name and role) and
  the export id.
- One row per employee and day: clock-in and clock-out times, break minutes,
  worked minutes, expected minutes, the difference, an anomaly flag (a
  clock-in without its clock-out: still open, or followed by another
  clock-in; it is listed on its clock-in day as `09:00-`, and later days of a
  still-open session are flagged without repeating the start time; a
  clock-out that closed no session; or work that started less than the
  schedule's minimum daily rest after the previous workday ended), a
  "corrected" flag (a correction changed or replaced a record of that day, or
  an approved correction added a punch to it), the integrity status of the employee's time records
  (verified, tampered, legacy or no data), the time zone of the row and
  whether the employee was employed that day (see "Employment days" above).
- Expected minutes come from the schedule in force that day, less time not
  owed: 0 on a holiday of the employee's location calendar and on a day of
  approved leave, half on a half day of leave. The timesheet on the time
  page, the month-close snapshot and the reports use the same figure.

The integrity status checks every stored record of the employee: each
record's keyed signature, the order and links of the chain, and the anchor
that names its newest record (so deleted, inserted, edited or truncated
records show as tampered). It cannot tell that records and anchor were both
rewound to an earlier state; the scheduled chain verification
(`audit.verify-chain`) detects that by comparing with its previous run.

The day before and the day after the period are read too, so a night shift
across the first or last midnight is counted on the right days. A shift longer
than that across a period edge is cut at the edge of what was read.

Every response carries `X-Export-Id` and `X-Content-SHA256` headers and is
sent with `Cache-Control: no-store`. Browsers on another origin may read these
and `Content-Disposition`. CSV and PDF are downloads named
`registro-jornada-<start>-<end>[-<employee id prefix>].<csv|pdf>`.

## Correction references (TIM-003)

An approved correction is a new time record that references the record it
corrects. That reference must name a record of the same employee; a
`correction` record must always have one. The timesheet and the exports refuse
to resolve an employee whose records break this rule, rather than guess, so
the employee's timesheet and export fail until someone reviews them.

The API enforces the rule: a correction request can only reference the
requester's own records (`404 REF_EVENT_NOT_FOUND` otherwise), and approving a
pending request re-checks the reference (`409 INVALID_REFERENCE`; reject the
request instead). Records approved before this check existed may still break
the rule. Time records are append-only legal records, so LibreHR never changes
them automatically. To find them, run this read-only query as the database
superuser (the application roles are bound by row-level security and see
nothing outside a request):

```sql
-- Approved time records whose correction reference cannot be resolved.
SELECT e.organization_id, e.employee_id, e.id AS event_id, e.event_type,
       e.ref_event_id, e.recorded_at,
       CASE
         WHEN e.ref_event_id IS NULL THEN 'correction without reference'
         WHEN o.id IS NULL THEN 'reference not found'
         ELSE 'reference to another employee'
       END AS problem
FROM time_events e
LEFT JOIN time_events o ON o.id = e.ref_event_id
WHERE (e.event_type = 'correction' AND e.ref_event_id IS NULL)
   OR (e.ref_event_id IS NOT NULL
       AND (o.id IS NULL
            OR o.employee_id <> e.employee_id
            OR o.organization_id <> e.organization_id))
ORDER BY e.organization_id, e.employee_id, e.recorded_at;

-- Pending correction requests that approval would refuse.
SELECT c.organization_id, c.employee_id, c.id AS correction_id
FROM time_corrections c
LEFT JOIN time_events o ON o.id = c.ref_event_id
WHERE c.status = 'pending'
  AND ((c.proposed_event_type = 'correction' AND c.ref_event_id IS NULL)
    OR (c.ref_event_id IS NOT NULL
        AND (o.id IS NULL
             OR o.employee_id <> c.employee_id
             OR o.organization_id <> c.organization_id)));
```

The output holds ids only. Reject the pending requests it lists. Each
approved record it lists needs a human decision (with whoever is responsible
for working-time compliance) before anything is done, because the hash chain
and the Labour Inspectorate record depend on those rows staying as recorded.

## Verifying a CSV

The last line of the CSV is `# sha256=<hash>`: the SHA-256 of every byte
before that line. The file starts with a byte-order mark (so spreadsheet
software reads the accents correctly) that is not part of the hash, so strip
its 3 bytes first:

```sh
tail -c +4 registro-jornada.csv | head -n -1 | sha256sum   # Linux
tail -c +4 registro-jornada.csv | sed '$d' | shasum -a 256 # macOS
```

The result must equal the hash on the last line, the `X-Content-SHA256`
header and the hash in the audit log. Editing the file in a spreadsheet and
saving it again changes the bytes, so verify the file as downloaded.

## PDFs and the audit log

A PDF is not hashed itself. Each page footer shows the export id and the CSV
content hash. Every successful export writes one `time.export` entry to the
audit log, with the export id, scope, format, language, period, number of
employees, content hash and, for one employee, their id. It holds no names or
emails. To check a PDF, find its export id in the audit log and compare the
hash.

The PDF uses the standard Helvetica fonts, which are not embedded, and Latin-1
text: Catalan and Spanish accents print correctly, characters outside Latin-1
print as `?`.
