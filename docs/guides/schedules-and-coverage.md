# Schedule and coverage configuration

The time and leave calculations require explicit organization settings. Existing departments are deliberately left unconfigured by migration `0016_department_coverage.sql`; there is no automatic minimum-presence percentage.

1. Sign in as an administrator and open **Settings → Departments**. For each department, enter a whole-number minimum presence percentage and select **Save coverage**. Enter `0` only if the organization intentionally applies no minimum presence threshold. Leave requests for a department without a configured threshold return `COVERAGE_NOT_CONFIGURED`. With a nonzero threshold, half-day requests or existing half-day absences return `COVERAGE_UNVERIFIABLE`: the current data model does not record which half of the day is affected, so it cannot verify overlapping coverage reliably.
2. Open **Settings → Work schedules**. Find the employee, enter an effective date, minimum daily rest and a rule for every day of the week. Enter `0` hours and `0` break minutes explicitly for days with no scheduled work. If the organization has a working-week template (Settings → Organization), its hours fill the empty day fields when the form opens, and **Use working-week template** resets them to it. Break minutes are never prefilled, and the template is not applied to any assignment you have not reviewed and saved. Save the assignment.
3. Timesheets and inspection exports return `SCHEDULE_NOT_CONFIGURED` when a requested day has no applicable schedule rule; they do not assume an eight-hour day.

Schedule assignments are effective-dated, and history only moves forward:

- To change a schedule (for example a reduced working day), save a new one with the date it takes effect. If the employee's current schedule is open-ended and started earlier, it now ends the day before; the screen says on which day. Its rules are kept, so timesheets and exports for earlier days still use them. Closing it is audited (`schedule.assignment.close`) along with the new assignment (`schedule.assign`).
- A start date on or before the start of the employee's latest schedule, or inside an earlier schedule that already ended, is refused with `409 SCHEDULE_OVERLAP`. Past schedules are never rewritten. To correct a mistake, save a corrected schedule from the next date that is still open.
- A start date inside a month already closed for the employee (TIM-004 month close) is refused with `409 SCHEDULE_PERIOD_CLOSED`, because the closed month's expected hours must not change. Reopen the month first if the change is really needed.

The administrator must choose working-time settings appropriate to the organization and applicable agreements; the form does not determine legal compliance.

### Working-time warnings on rosters (TIM-005)

Assigning shifts (`POST /v1/shifts/assignments`), generating a roster (`POST /v1/shifts/generate-roster`) and approving a shift swap (`PATCH /v1/shifts/swaps/{id}`) save the change and return `warnings` (at most 200) and `warningCount` (all of them). The shifts page lists them after a roster generation or a swap approval. Warnings never block a change, since a collective agreement may allow other limits.

The limits come from the organization's working-time policy. An administrator sets it in **Settings → Working-time limits** (`GET`/`PATCH /v1/settings/working-time`, administrator session only, no personal access tokens). Until it is saved, the Spanish statutory values apply:

| Setting                       | Default             | Allowed                           |
| ----------------------------- | ------------------- | --------------------------------- |
| Minimum rest between workdays | 12 h (ET art. 34.3) | 1 to 24 h                         |
| Maximum ordinary hours a day  | 9 h (ET art. 34.3)  | 1 to 24 h                         |
| Maximum hours a week          | 40 h (ET art. 34.1) | 1 to 80 h                         |
| Weekly maximum measured       | every ISO week      | every ISO week, or annual average |

Values go in steps of 0.25 h and the daily maximum may not exceed the weekly one (`422 INVALID_WORKING_TIME_POLICY`). **Use statutory values** refills the form with the defaults; save to apply them. Each change is recorded in the audit log as `organization.working_time_updated` with the previous and new values. Check the figures against the applicable collective agreement: the form does not determine legal compliance.

- `minimum_rest`: a shift starts less than the required rest after the previous shift ends. The rest comes from the employee's schedule in force on that day, else the organization's default schedule, else the policy's minimum rest. Night shifts end on the next day, and times are worked out in the employee's location time zone (else the organization's), so changes to and from summer time count real hours.
- `maximum_daily_hours`: worked time (shift length minus its break) of one shift above the daily maximum. A night shift counts on the day it starts.
- `maximum_weekly_hours` (every ISO week): worked time of the shifts starting in one Monday-to-Sunday week above the weekly maximum.
- `maximum_annual_hours` (annual average): worked time of the shifts starting in one calendar year above the weekly maximum × days in the year / 7 (2085.7 h for 40 h in a 365-day year), dated 1 January. ET art. 34.1 lets a 40-hour week be an annual average, so a long week alone is not flagged. This is an upper bound: holidays and vacation are not deducted, and a part-year contract is checked against the whole year, so compare it with the annual hours of your collective agreement.

Only the days the change touched are reported, together with the shifts around them (the whole calendar year with the annual average).

Clock records are checked against the minimum rest only. The timesheet (time page, month close and the TIM-006 export) flags a day as `insufficient_rest` when its first clock-in comes less than the minimum daily rest after the last clock-out of the previous workday, using the same rule, rest and time zone as the roster warnings: the rest of the employee's schedule in force on that day, else the organization's default schedule, else the policy's minimum rest. Every schedule stores its own minimum rest (12 h unless set otherwise), so the policy value only decides days no schedule covers, such as work clocked outside the employee's employment period in the TIM-006 export; to change the rest for scheduled employees, edit their schedules. Sessions are grouped into workdays by the local date of their clock-in, so a split shift is one workday and a night shift belongs to the day it starts. A workday with no clock-out is not checked, since it is already flagged as a missing clock-out. Clocked hours are not checked against the daily or weekly maximum.

Coverage and schedule changes are recorded in the audit log. Authorization is enforced by the API. Working-time exports use each employee location’s time zone, falling back to the organization time zone, and read the adjacent day on either side of the requested period. Longer shifts crossing a period edge can be truncated at the edge of that window. Exports do not calculate payroll; see the [working-time export guide](time-exports.md) for limits.

## Blackout periods (LEA-007)

A blackout period blocks new leave requests on its dates. Without a department it applies to the whole organization; with one it applies to that department's primary and active secondary members.

- **Org-wide blackouts** are created and removed by administrators (`org.write`).
- **Department blackouts** are created and removed by administrators, or by a manager (approve scope beyond self) who is that department's lead. The lead is set when the department is created (`leadEmployeeId` on `POST /v1/org/departments`); changing it later is not yet available in the API or the settings screen. Leading a department gives an employee-role user no blackout rights.
- `POST /v1/leave/blackouts` creates one (`endDate` on or after `startDate`) and `DELETE /v1/leave/blackouts/{id}` removes one. Both are audited with ids and dates; a department or blackout of another organization gets the same 404 as an unknown id.

## Approval delegations (LEA-008)

A manager who will be away can let a colleague decide their team's leave requests for a date range. A delegation hands over approve power, so the rules are:

- Only a role that approves leave for others (`leave.request.approve` beyond self: administrators and managers) can create one with `POST /v1/leave/delegations`. Employees and auditors get 403, even when they are someone's manager of record.
- The delegate must be another employee of the same organization: yourself gets `422 SELF_DELEGATION`; an unknown id or one of another organization gets `404 DELEGATE_NOT_FOUND`. `endDate` must be on or after `startDate`.
- A delegation counts only while the delegating employee's current role still approves for others. It is checked when a request is decided and when the approvals inbox is built, so a downgraded manager's delegations stop working without being deleted. Delegations never cover time corrections.
- Creation is audited with ids and dates only (the free-text reason is not copied into the audit log).

# Manager access to time records

Managers can view and export time records for their direct reports (TIM-004).
The reporting relationship is resolved within the active organization; access to
other employees remains subject to the caller's role and scope. This affects
authorization for time records and exports.
