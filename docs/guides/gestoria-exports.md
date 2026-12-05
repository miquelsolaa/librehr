# Monthly gestoría exports

Open **Reports** as an administrator, choose a month and file format under **Gestoría Payroll Export**, and select **Download export**. To customize the columns, use the Reports API. Personal access tokens cannot download this report. Use `GET /v1/reports/gestoria/export` with `periodYearMonth=YYYY-MM`. Select `format=csv` or `format=xlsx`. The default is CSV.

Use `columns` to choose column keys in order, separated by commas. To rename a heading, use `key:Label`. For example, `columns=employeeId,workedDays:Dias,workedHours` selects three columns. The API reference lists the supported keys. Defaults include the employee's internal ID. Select `nationalId` explicitly when the recipient needs DNI/NIE.

The report uses dated employment records, recorded working time and approved absences. It leaves schedule-dependent values blank when no schedule is configured. Absences are grouped by category without the original reasons. The audit log records the month, format, column keys and row count. The report does not calculate payroll or amounts owed.
