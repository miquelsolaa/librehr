# Schedule and coverage configuration

The time and leave calculations require explicit organization settings. Existing departments are deliberately left unconfigured by migration `0016_department_coverage.sql`; there is no automatic minimum-presence percentage.

1. Sign in as an administrator and open **Settings → Departments**. For each department, enter a whole-number minimum presence percentage and select **Save coverage**. Enter `0` only if the organization intentionally applies no minimum presence threshold. Leave requests for a department without a configured threshold return `COVERAGE_NOT_CONFIGURED`. With a nonzero threshold, half-day requests or existing half-day absences return `COVERAGE_UNVERIFIABLE`: the current data model does not record which half of the day is affected, so it cannot verify overlapping coverage reliably.
2. Open **Settings → Work schedules**. Find the employee, enter an effective date, minimum daily rest and a rule for every day of the week. Enter `0` hours and `0` break minutes explicitly for days with no scheduled work. If the organization has a working-week template (Settings → Organization), its hours fill the empty day fields when the form opens, and **Use working-week template** resets them to it. Break minutes are never prefilled, and the template is not applied to any assignment you have not reviewed and saved. Save the assignment.
3. Timesheets and inspection exports return `SCHEDULE_NOT_CONFIGURED` when a requested day has no applicable schedule rule; they do not assume an eight-hour day.

Schedule assignments are effective-dated. This first version rejects a new assignment that overlaps an existing assignment, rather than rewriting history. Editing or closing an existing open-ended assignment is not yet available in this screen. The administrator must choose working-time settings appropriate to the organization and applicable agreements; the form does not determine legal compliance.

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
